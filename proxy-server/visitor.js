import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { form, slug, append } from "./common.js";
import { stages } from "./gate-unlock.js";
import { resource } from "./sample-resources.js";
import { failure, crm } from "../src/app/functions/lib/hubspot-client.js";

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^<>\r\n]+$/);
const details = {
  firstname: name,
  company: name,
  jobtitle: name,
  phone: z
    .string()
    .trim()
    .regex(/^\+?[\d ().-]{7,30}$/)
    .refine((s) => s.replace(/\D/g, "").length >= 7),
};
const gateInput = z.strictObject({
  ...form,
  asset: slug,
  ...z.object(details).partial().shape,
});
const denied = () => failure(403, "Verification required");
function allowed(p, stage) {
  return (
    !stage ||
    (stages.includes(stage) &&
      stages.indexOf(p.lifecyclestage) >= stages.indexOf(stage))
  );
}
function needed(p, stage) {
  const keys =
    stage && stage !== "subscriber" ? Object.keys(details) : ["firstname"];
  return keys.filter((k) => !p[k]?.trim());
}
function profile(contact) {
  const { email, firstname, company } = contact.properties;
  return { verified: true, email, firstname, company };
}
export function visitors(app, env, store, api, queue, send = fetch) {
  const secret = env.SESSION_SECRET;
  const configured = secret?.length >= 32;
  const testMode = /@resend\.dev(?:>|$)/i.test(env.RESEND_FROM || "");
  const recipient = env.RESEND_TEST_RECIPIENT?.trim().toLowerCase();
  const delivery = Boolean(
    configured &&
    env.RESEND_API_KEY &&
    env.RESEND_FROM &&
    (!testMode || recipient),
  );
  const options = { delivery, ...(testMode && { testMode: true }) };
  const { db } = store;
  db.exec(`CREATE TABLE IF NOT EXISTS visitors(id TEXT PRIMARY KEY,email TEXT,contact TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS challenges(email TEXT PRIMARY KEY,signature TEXT,attempts INTEGER,expires INTEGER);`);
  const sign = (...data) =>
    createHmac("sha256", secret)
      .update(JSON.stringify(data))
      .digest("base64url");
  const cookie = {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    partitioned: true,
    path: "/api",
  };
  function read(req) {
    if (!configured) return;
    const match = req.headers.cookie?.match(
      /(?:^|; *)suite_session=([\w-]{43})\.([\w-]{43})(?:;|$)/,
    );
    if (
      !match ||
      !timingSafeEqual(
        Buffer.from(match[2]),
        Buffer.from(sign("session", match[1])),
      )
    )
      return;
    return db
      .prepare("SELECT * FROM visitors WHERE id=? AND expires>?")
      .get(match[1], Date.now());
  }
  function issue(req, res, email, contact = null) {
    if (!configured) return;
    const previous = read(req);
    if (!contact && previous?.email === email) return;
    const id = randomBytes(32).toString("base64url"),
      maxAge = contact ? 7 * 86400000 : 86400000;
    db.prepare("DELETE FROM visitors WHERE expires<=? OR id=?").run(
      Date.now(),
      previous?.id ?? "",
    );
    db.prepare("INSERT INTO visitors VALUES(?,?,?,?)").run(
      id,
      email,
      contact,
      Date.now() + maxAge,
    );
    res.cookie("suite_session", id + "." + sign("session", id), {
      ...cookie,
      maxAge,
    });
  }
  async function current(session) {
    if (!session?.contact) throw denied();
    const contact = await api.request(
      crm +
        "/contacts/" +
        session.contact +
        "?properties=email,firstname,company,phone,jobtitle,lifecyclestage,suite_unlocked_assets",
    );
    if (
      String(contact.id) !== session.contact ||
      contact.properties.email?.toLowerCase() !== session.email
    )
      throw denied();
    return contact;
  }
  function describe(contact) {
    const p = contact.properties;
    return {
      ...profile(contact),
      access: store.assets().map((a) => ({
        asset: a.asset_slug,
        eligible: allowed(p, a.required_stage),
        missing: needed(p, a.required_stage),
      })),
    };
  }
  app.get("/api/session/profile", async (req, res) => {
    const s = read(req);
    if (!s?.contact)
      return res.json({ verified: false, email: s?.email, ...options });
    try {
      res.json(describe(await current(s)));
    } catch (e) {
      if (![403, 404].includes(e.status)) throw e;
      db.prepare("DELETE FROM visitors WHERE id=?").run(s.id);
      res
        .clearCookie("suite_session", cookie)
        .json({ verified: false, ...options });
    }
  });
  app.post("/api/session/logout", (req, res) => {
    const s = read(req);
    if (s) db.prepare("DELETE FROM visitors WHERE id=?").run(s.id);
    res.clearCookie("suite_session", cookie).json({ ok: true });
  });
  app.post(
    "/api/session/start",
    rateLimit({ windowMs: 600000, limit: 5 }),
    async (req, res) => {
      const { email } = z.strictObject(form).parse(req.body);
      if (!delivery) throw failure(503, "No verification provider");
      if (testMode && email !== recipient) throw denied();
      const now = Date.now(),
        expires = now + 600000,
        code = String(randomInt(100000, 1000000));
      db.prepare("DELETE FROM challenges WHERE expires<=?").run(now);
      const existing = db
        .prepare("SELECT expires FROM challenges WHERE email=?")
        .get(email);
      if (existing && existing.expires > expires - 60000)
        return res.status(429).json({ error: "Please wait one minute." });
      db.prepare("INSERT OR REPLACE INTO challenges VALUES(?,?,0,?)").run(
        email,
        sign("otp", email, code, expires),
        expires,
      );
      try {
        const r = await send("https://api.resend.com/emails", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(12000),
          headers: {
            Authorization: "Bearer " + env.RESEND_API_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: env.RESEND_FROM,
            to: [email],
            subject: "Your Pmorix sign-in code",
            text:
              "Your verification code is " +
              code +
              ". It expires in 10 minutes. If you did not request this code, ignore this email.",
          }),
        });
        if (!r.ok) throw failure(503, "Email unavailable");
      } catch (e) {
        db.prepare("DELETE FROM challenges WHERE email=? AND expires=?").run(
          email,
          expires,
        );
        throw e;
      }
      res.json({ sent: true });
    },
  );
  app.post("/api/session/verify", async (req, res) => {
    const { email, code, firstname } = z
      .strictObject({
        ...form,
        code: z.string().regex(/^\d{6}$/),
        firstname: name.optional(),
      })
      .parse(req.body);
    const row = db
      .prepare(
        "UPDATE challenges SET attempts=attempts+1 WHERE email=? AND expires>? AND attempts<5 RETURNING *",
      )
      .get(email, Date.now());
    if (
      !configured ||
      !row ||
      !timingSafeEqual(
        Buffer.from(row.signature),
        Buffer.from(sign("otp", email, code, row.expires)),
      )
    )
      throw denied();
    db.prepare("DELETE FROM challenges WHERE email=?").run(email);
    const contact = await queue(async () => {
      const saved = await api.upsert(email, (p, exists) => ({
        ...(!exists && { lifecyclestage: "subscriber" }),
        ...(!p.firstname && firstname ? { firstname } : { email }),
      }));
      return current({ email, contact: String(saved.id) });
    });
    issue(req, res, email, String(contact.id));
    res.json(describe(contact));
  });
  async function unlock(req) {
    const data = gateInput.parse(req.body),
      s = read(req);
    if (!s?.contact || s.email !== data.email) throw denied();
    const { properties: p, id } = await current(s),
      v = store.asset(data.asset);
    if (!v || !allowed(p, v.required_stage)) throw denied();
    const url = new URL(v.resource_url);
    if (url.protocol !== "https:" || url.username || url.password)
      throw denied();
    const missing = needed(p, v.required_stage);
    if (missing.some((k) => !data[k])) return { missing };
    const patch = Object.fromEntries(missing.map((k) => [k, data[k]]));
    if (
      missing.length ||
      !p.suite_unlocked_assets?.split(";").includes(data.asset)
    ) {
      await api.request(crm + "/contacts/" + id, "PATCH", {
        properties: {
          ...patch,
          suite_unlocked_assets: append(p.suite_unlocked_assets, data.asset),
          suite_last_interaction_type: "gated_content",
        },
      });
    }
    return resource(url);
  }
  return { issue, unlock };
}
