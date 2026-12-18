import { openStore } from "./db/sqlite-store.js";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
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
) {
  const app = express();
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
      methods: ["GET", "POST"],
      allowedHeaders: ["Content-Type", "Idempotency-Key"],
    }),
    express.json({ limit: "16kb" }),
  );
  app.get("/api/health", (_, res) =>
    res.json({ ok: true, configured: !!env.PRIVATE_APP_ACCESS_TOKEN }),
  );
  app.get("/api/events", (_, res) => res.json({ events: store.events() }));
  app.get("/api/gated-assets", (_, res) =>
    res.json({ assets: store.assets() }),
  );
  app.get("/api/quote-catalog", (_, res) =>
    res.json({ prices: quote.catalog(env) }),
  );
  app.get("/api/booking-slot", (req, res) => {
    const input = booking.query.parse(req.query);
    res.json({ slots: store.slots(input) });
  });
  for (const [route, handler] of Object.entries({
    "quote-submit": quote,
    "event-register": event,
    "booking-slot": booking,
    "gate-unlock": gate,
  })) {
    app.post("/api/" + route, async (req, res) => {
      const input = handler.schema.parse(req.body);
      if (!env.PRIVATE_APP_ACCESS_TOKEN) throw failure(503, "Token missing");
      // Never cache a protected URL. Re-check signed identity and entitlement every time.
      if (handler === gate)
        return res.json(await queue(() => gate.handle(input, api, env, store)));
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
        once(id, input, (mark, hold) => {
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
          return handler.handle(input, tracked, env, store, hold);
        }),
      );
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
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  config({
    path: fileURLToPath(new URL(".env", import.meta.url)),
    quiet: true,
  });
  const file = fileURLToPath(new URL("requests.sqlite", import.meta.url));
  createApp(process.env, file).listen(3000, "localhost", () =>
    console.log("http://localhost:3000/api"),
  );
}
