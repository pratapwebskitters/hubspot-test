import { editorPolicy } from "./module-policy.js";
import { attribution } from "./attribution.js";
import { visitors } from "./visitor.js";
import { mountAdmin } from "./admin.js";
import { openStore } from "./db/sqlite-store.js";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { config } from "dotenv";
import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import {
  client,
  serial,
  failure,
} from "../src/app/functions/lib/hubspot-client.js";
import * as quote from "./quote-submit.js";
import * as event from "./event-register.js";
import * as booking from "./booking-slot.js";
import * as gate from "./gate-unlock.js";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function journal(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, fingerprint TEXT, result TEXT)",
  );
  const read = db.prepare("SELECT * FROM requests WHERE id=?");
  const begin = db.prepare("INSERT INTO requests VALUES (?,?,NULL)");
  const done = db.prepare("UPDATE requests SET result=? WHERE id=?");
  const clear = db.prepare("DELETE FROM requests WHERE id=?");
  return async (id, input, run) => {
    const fingerprint = digest(input);
    const previous = read.get(id);
    if (previous) {
      if (previous.fingerprint !== fingerprint || !previous.result)
        throw failure(409, "Conflict or pending review");
      return JSON.parse(previous.result);
    }
    begin.run(id, fingerprint);
    let mutated = false,
      release;
    try {
      const result = await run(
        () => {
          mutated = true;
        },
        (undo) => {
          release = undo;
        },
      );
      done.run(JSON.stringify(result), id);
      return result;
    } catch (error) {
      // Preserve uncertain writes for reconciliation, including process crashes.
      if (!mutated) {
        release?.();
        clear.run(id);
      }
      throw error;
    }
  };
}
export function createApp(
  env = process.env,
  file = ":memory:",
  transport = fetch,
  mailTransport = fetch,
  cmsTransport = fetch,
) {
  const app = express();
  if (env.RAILWAY_SERVICE_ID) app.set("trust proxy", 1);
  const origins = (
    env.ALLOWED_ORIGINS || "http://localhost:3000,http://localhost:5173"
  )
    .split(",")
    .map((s) => s.trim());
  const store = openStore(file, env.BOOKING_OWNER_EMAIL);
  app.locals.store = store;
  const once = journal(store.db);
  const queue = serial();
  const api = client(env.PRIVATE_APP_ACCESS_TOKEN, transport);
  app.disable("x-powered-by");
  const schedule = booking.schedule(api, env, store);
  app.use("/api/admin/booking-slots", (req, res, next) => {
    if (req.method !== "GET")
      res.on("finish", () => {
        if (res.statusCode < 300) schedule.clear();
      });
    next();
  });
  mountAdmin(app, env, store, queue);
  app.get("/api/health", (_, res) => {
    store.db.prepare("SELECT id FROM suite_events LIMIT 1").get();
    res.set("Cache-Control", "no-store").json({
      ok: true,
      configured: !!env.PRIVATE_APP_ACCESS_TOKEN,
      crmAtStartup: app.locals.crmAtStartup,
    });
  });
  app.use(
    "/api",
    rateLimit({ windowMs: 60000, limit: 60 }),
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      if (
        (req.method !== "GET" || req.headers.origin) &&
        !origins.includes(req.headers.origin)
      )
        return res.sendStatus(403);
      next();
    },
    cors({
      origin: origins,
      credentials: true,
      methods: ["GET", "POST"],
      allowedHeaders: [
        "Content-Type",
        "Idempotency-Key",
        "X-Suite-Attribution",
      ],
    }),
    express.json({ limit: "16kb" }),
  );
  const policy = editorPolicy(env, cmsTransport);
  app.use("/api", (req, res, next) => {
    req.attribution = attribution(req.get("X-Suite-Attribution"));
    next();
  });
  const visitor = visitors(app, env, store, api, queue, mailTransport, policy);
  app.get("/api/events", (_, res) => res.json({ events: store.events() }));
  app.get("/api/gated-assets", (_, res) =>
    res.json({ assets: store.assets() }),
  );
  app.get("/api/quote-catalog", async (_, res) => {
    const settings = await policy("quote");
    res.json(quote.publicCatalog(env, settings));
  });
  app.get("/api/booking-slot", async (req, res) => {
    const input = booking.query.parse(req.query);
    const config = await policy("booking");
    res.json({
      slots: await schedule.list(input),
      party_limit: config?.party_limit ?? 1000000,
    });
  });
  for (const [route, handler] of Object.entries({
    "quote-submit": quote,
    "event-register": event,
    "booking-slot": booking,
    "gate-unlock": gate,
  })) {
    app.post("/api/" + route, async (req, res) => {
      if (handler === gate && req.body?.proof === undefined)
        return res.json(await queue(() => visitor.unlock(req)));
      const input = handler.schema.parse(req.body);
      if (!env.PRIVATE_APP_ACCESS_TOKEN) throw failure(503, "Token missing");
      // Never cache a protected URL. Re-check signed identity and entitlement every time.
      if (handler === gate) {
        const granted = await queue(() =>
          gate.handle(input, api, env, store, req.attribution),
        );
        visitor.issue(req, res, input.email);
        return res.json(granted);
      }
      const key = handler === quote ? req.get("Idempotency-Key") : input.rowId;
      if (handler === quote && !/^[a-zA-Z0-9_-]{8,128}$/.test(key || ""))
        throw failure(400, "Missing key");
      const id = digest([
        env.JOURNAL_NAMESPACE || "pmorix",
        route,
        input.email,
        key,
      ]);
      delete input.website;
      const result = await queue(() =>
        once(id, input, async (mark, hold) => {
          const settings = await policy(
            handler === booking
              ? "booking"
              : handler === event
                ? "event"
                : "quote",
          );
          const tracked = client(
            env.PRIVATE_APP_ACCESS_TOKEN,
            async (url, options) => {
              const write =
                options.method !== "GET" && !url.endsWith("/search");
              try {
                const response = await transport(url, options);
                // A lost response or a server error can conceal a committed write.
                if (
                  write &&
                  (response.ok ||
                    response.status >= 500 ||
                    response.status === 408)
                )
                  mark();
                return response;
              } catch (error) {
                if (write) mark();
                throw error;
              }
            },
          );
          return handler
            .handle(input, tracked, env, store, hold, {
              settings,
              mailTransport,
              attribution: req.attribution,
            })
            .finally(() => {
              if (handler === booking) schedule.clear();
            });
        }),
      );
      visitor.issue(req, res, input.email);
      res.json(result);
    });
  }
  app.use((err, req, res, next) => {
    let status = err.name === "ZodError" ? 400 : err.status;
    if (
      err.message?.startsWith("HubSpot HTTP") ||
      ![400, 403, 409, 413, 503].includes(status)
    )
      status = 502;
    res.status(status).json({
      error: {
        400: "Invalid request",
        403: "Access denied",
        409: "Unavailable or pending review",
        413: "Payload too large",
        502: "HubSpot request failed",
        503: "Service not configured or paused",
      }[status],
    });
  });
  return app;
}
export function runtime(env) {
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid PORT");
  const hosted = env.NODE_ENV === "production" || !!env.RAILWAY_SERVICE_ID;
  if (env.RAILWAY_SERVICE_ID && env.RAILWAY_VOLUME_MOUNT_PATH !== "/data")
    throw Error("Attach a persistent Railway volume at /data");
  const dir = env.RAILWAY_VOLUME_MOUNT_PATH || env.DATA_DIR;
  if (hosted && !dir) throw Error("Persistent DATA_DIR required");
  return {
    port,
    host: hosted ? "0.0.0.0" : "localhost",
    file: dir
      ? join(dir, "requests.sqlite")
      : fileURLToPath(new URL("requests.sqlite", import.meta.url)),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  config({
    path: fileURLToPath(new URL(".env", import.meta.url)),
    quiet: true,
  });
  process.umask(0o077);
  const { port, host, file } = runtime(process.env);
  const app = createApp(process.env, file);
  if (process.env.RAILWAY_SERVICE_ID && process.env.PRIVATE_APP_ACCESS_TOKEN) {
    // One read per boot. Public probes must not consume CRM API quota.
    client()
      .request("/crm/v3/properties/contacts/suite_last_interaction_type")
      .then((field) => {
        app.locals.crmAtStartup = field.groupName === "cms_suite_activity";
      })
      .catch((error) => {
        app.locals.crmAtStartup = false;
        console.warn("CRM startup check failed", error.status ?? "network");
      });
  }
  const server = app.listen(port, host, () =>
    console.log("Listening on port", port),
  );
  process.once("SIGTERM", () => server.close(() => app.locals.store.close()));
}
