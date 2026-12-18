import express from "express";
import { rateLimit } from "express-rate-limit";
import { createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { slug } from "./common.js";
import { stages } from "./gate-unlock.js";

const hash = (s) => createHash("sha256").update(s).digest();
const revision = (row) => hash(JSON.stringify(row)).toString("hex");
const label = z.string().trim().min(1).max(250);
const date = z.int().positive().max(253402300799999);
const capacity = z.int().min(1).max(1000000);
const count = z.int().nonnegative();
const resources = {
  events: [
    "suite_events",
    z
      .strictObject({
        event_slug: slug,
        event_title: label,
        event_date: date,
        location_or_url: label,
        max_capacity: capacity,
        seats_booked: count.default(0),
        status: z.enum(["open", "waitlist", "closed"]).default("open"),
      })
      .refine(
        (r) => r.seats_booked <= r.max_capacity,
        "Seats booked exceeds capacity",
      ),
  ],
  "booking-slots": [
    "suite_booking_slots",
    z
      .strictObject({
        slot_code: slug,
        service_name: label,
        slot_start: date,
        duration_mins: z.int().min(1).max(1440),
        owner_email: z.union([z.literal(""), z.email().max(254)]).default(""),
        max_bookings: capacity.default(1),
        current_bookings: count.default(0),
        is_active: z
          .union([z.boolean(), z.literal(0), z.literal(1)])
          .transform(Number)
          .default(1),
      })
      .refine(
        (r) => r.current_bookings <= r.max_bookings,
        "Bookings exceed capacity",
      ),
  ],
  "gated-assets": [
    "suite_gated_assets",
    z.strictObject({
      asset_slug: slug,
      title: label,
      category: z.enum(["whitepaper", "course_preview", "case_study"]),
      summary: z.string().trim().min(1).max(2000),
      resource_url: z
        .url({ protocol: /^https$/ })
        .max(4096)
        .refine((s) => {
          if (!URL.canParse(s)) return false;
          const u = new URL(s);
          return !u.username && !u.password;
        }, "Use an HTTPS URL without credentials"),
      required_stage: z.enum(stages),
    }),
  ],
};
const view = (row) => ({ ...row, revision: revision(row) });
export function mountAdmin(app, env, { db, transaction }, queue) {
  const security = (_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    next();
  };
  for (const file of ["admin.html", "admin.js", "admin.css"]) {
    app.get(
      file === "admin.html" ? "/admin" : "/admin/" + file,
      security,
      (_req, res) =>
        res.sendFile(
          fileURLToPath(new URL("./public/" + file, import.meta.url)),
          { cacheControl: false },
        ),
    );
  }
  const router = express.Router();
  app.use(
    "/api/admin",
    security,
    rateLimit({
      windowMs: 60000,
      limit: 15,
      skipSuccessfulRequests: true,
      message: { error: "Too many unsuccessful attempts. Wait a minute." },
    }),
    (req, res, next) => {
      const key = env.ADMIN_API_KEY;
      if (!key || key.trim().length < 32)
        return res
          .status(503)
          .json({ error: "Admin access is not configured." });
      if (!timingSafeEqual(hash(key), hash(req.get("x-admin-key") || "")))
        return res.status(401).json({ error: "Invalid admin key." });
      next();
    },
    express.json({ limit: "16kb" }),
    router,
  );
  // SQLite can reuse the largest deleted row ID. CRM and replay journal references must remain unique.
  db.exec(
    "CREATE TABLE IF NOT EXISTS inventory_ids (name TEXT PRIMARY KEY, last_id INTEGER NOT NULL)",
  );
  for (const [route, [table, schema]] of Object.entries(resources)) {
    db.prepare(
      "INSERT OR IGNORE INTO inventory_ids VALUES (?,(SELECT COALESCE(MAX(id),0) FROM " +
        table +
        "))",
    ).run(table);
    const one = db.prepare("SELECT * FROM " + table + " WHERE id=?");
    const base = "/" + route;
    router.get(base, (_req, res) =>
      res.json(
        db
          .prepare("SELECT * FROM " + table + " ORDER BY id DESC")
          .all()
          .map(view),
      ),
    );
    router.get(base + "/:id", (req, res) => {
      const row = one.get(req.params.id);
      return row
        ? res.json(view(row))
        : res.status(404).json({ error: "Record not found." });
    });
    async function write(req, res) {
      const create = req.method === "POST",
        remove = req.method === "DELETE";
      const { id: bodyId, ...fields } = req.body ?? {};
      let id = req.params.id ?? req.query.id ?? bodyId;
      if (
        create
          ? id !== undefined
          : !/^[1-9]\d*$/.test(String(id)) ||
            !Number.isSafeInteger(Number(id)) ||
            (bodyId !== undefined && String(bodyId) !== String(id))
      )
        return res.status(400).json({ error: "Invalid ID." });
      try {
        const [status, result] = await queue(() =>
          transaction(() => {
            const current = create ? null : one.get(id);
            if (!create && !current)
              return [404, { error: "Record not found." }];
            if (
              current &&
              req.get("If-Match") &&
              req.get("If-Match") !== '"' + revision(current) + '"'
            )
              return [
                409,
                { error: "Record changed. Refresh before editing again." },
              ];
            if (remove) {
              db.prepare("DELETE FROM " + table + " WHERE id=?").run(id);
              return [200, { deleted: true }];
            }
            const merged = { ...current, ...fields };
            delete merged.id;
            const parsed = schema.safeParse(merged);
            if (!parsed.success) {
              const issue = parsed.error.issues[0];
              return [
                400,
                {
                  error: [issue.path.join("."), issue.message]
                    .filter(Boolean)
                    .join(" — "),
                },
              ];
            }
            // Identifiers come only from the strict schema and fixed resource map.
            const keys = Object.keys(parsed.data),
              values = Object.values(parsed.data);
            if (create) {
              id = db
                .prepare(
                  "UPDATE inventory_ids SET last_id=last_id+1 WHERE name=? RETURNING last_id",
                )
                .get(table).last_id;
              db.prepare(
                "INSERT INTO " +
                  table +
                  " (id," +
                  keys.join(",") +
                  ") VALUES (?," +
                  keys.map(() => "?").join(",") +
                  ")",
              ).run(id, ...values);
            } else {
              db.prepare(
                "UPDATE " +
                  table +
                  " SET " +
                  keys.map((k) => k + "=?").join(",") +
                  " WHERE id=?",
              ).run(...values, id);
            }
            return [create ? 201 : 200, view(one.get(id))];
          }),
        );
        res.status(status).json(result);
      } catch (err) {
        if (err.errcode === 2067)
          return res
            .status(409)
            .json({ error: "That slug or code already exists." });
        throw err;
      }
    }
    router.post(base, write);
    router.put([base, base + "/:id"], write);
    router.delete([base, base + "/:id"], write);
  }
  router.use((_req, res) =>
    res.status(404).json({ error: "Unknown admin endpoint." }),
  );
}
