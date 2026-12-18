import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { failure } from "../../src/app/functions/lib/hubspot-client.js";

const { tables } = JSON.parse(
  readFileSync(new URL("../../schemas/hubdb-schemas.json", import.meta.url)),
);
const types = {
  NUMBER: "INTEGER",
  BOOLEAN: "INTEGER",
  DATETIME: "INTEGER",
  SELECT: "TEXT",
  TEXT: "TEXT",
  RICHTEXT: "TEXT",
  URL: "TEXT",
};
const constraints = {
  suite_events:
    "UNIQUE(event_slug), CHECK(seats_booked BETWEEN 0 AND max_capacity)",
  suite_booking_slots:
    "UNIQUE(slot_code), CHECK(current_bookings BETWEEN 0 AND max_bookings), CHECK(duration_mins>0)",
  suite_gated_assets: "UNIQUE(asset_slug)",
};
function samples(owner) {
  const today = new Date();
  const at = (days, hour) =>
    Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + days,
      hour,
    );
  return {
    suite_events: [
      [
        "pipeline-lab",
        "Build a better sales pipeline",
        at(7, 10),
        "Online workshop",
        32,
        24,
        "open",
      ],
      [
        "reporting-clinic",
        "CRM reporting clinic",
        at(14, 12),
        "Online workshop",
        18,
        15,
        "open",
      ],
      [
        "customer-roundtable",
        "Customer success roundtable",
        at(21, 9),
        "Bengaluru",
        20,
        20,
        "waitlist",
      ],
    ],
    suite_booking_slots: [
      ["audit-am", "CRM audit", at(2, 9), 30, owner, 1, 0, 1],
      ["audit-pm", "CRM audit", at(2, 13), 30, owner, 1, 0, 1],
      ["strategy", "Content strategy session", at(3, 10), 60, owner, 1, 0, 1],
    ],
    suite_gated_assets: [
      [
        "pipeline-guide",
        "The pipeline planning guide",
        "whitepaper",
        "Map your sales stages and identify gaps in follow-up.",
        "https://example.com/resources/pipeline.pdf",
        "lead",
      ],
      [
        "automation-preview",
        "First steps in automation",
        "course_preview",
        "Watch a walkthrough of a new lead handoff.",
        "https://example.com/resources/automation",
        "subscriber",
      ],
      [
        "retention-study",
        "A retention playbook",
        "case_study",
        "How a service team redesigned its renewal process.",
        "https://example.com/resources/retention.pdf",
        "customer",
      ],
    ],
  };
}
export function openStore(file = ":memory:", owner = "") {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  transaction(() => {
    const seed = samples(owner);
    for (const { name, columns } of tables) {
      if (!Object.hasOwn(constraints, name))
        throw Error("Unexpected inventory table");
      const fields = columns.map((c) => {
        if (!/^[a-z_]+$/.test(c.name) || !types[c.type])
          throw Error("Invalid schema column");
        const options =
          c.options?.map((o) => "'" + o.name.replaceAll("'", "''") + "'") ??
          (c.type === "BOOLEAN" ? [0, 1] : null);
        return (
          c.name +
          " " +
          types[c.type] +
          " NOT NULL" +
          (options
            ? " CHECK(" + c.name + " IN (" + options.join(",") + "))"
            : "")
        );
      });
      const existing = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(name);
      if (existing) continue;
      db.exec(
        "CREATE TABLE " +
          name +
          " (id INTEGER PRIMARY KEY, " +
          fields.join(",") +
          "," +
          constraints[name] +
          ") STRICT",
      );
      const insert = db.prepare(
        "INSERT INTO " +
          name +
          " (" +
          columns.map((c) => c.name).join(",") +
          ") VALUES (" +
          columns.map(() => "?").join(",") +
          ")",
      );
      for (const row of seed[name]) insert.run(...row);
    }
  });
  const events = () =>
    db
      .prepare(
        `SELECT CAST(id AS TEXT) rowId,event_slug,event_title,event_date,location_or_url,
 max_capacity,seats_booked,max_capacity-seats_booked remaining,status
 FROM suite_events WHERE event_date>? ORDER BY event_date`,
      )
      .all(Date.now());
  const slots = ({ date, service } = {}) => {
    const day = date ? Date.parse(date) : 0;
    return db
      .prepare(
        `SELECT CAST(id AS TEXT) rowId,service_name,slot_start AS start,duration_mins,
    max_bookings,current_bookings,max_bookings-current_bookings remaining FROM suite_booking_slots
    WHERE is_active=1 AND current_bookings<max_bookings AND slot_start>? AND slot_start>=? AND slot_start<?
    AND (? IS NULL OR service_name=?) ORDER BY slot_start`,
      )
      .all(
        Date.now(),
        day,
        day ? day + 86400000 : Number.MAX_SAFE_INTEGER,
        service ?? null,
        service ?? null,
      );
  };
  const assets = () =>
    db
      .prepare(
        "SELECT asset_slug,title,category,summary,required_stage FROM suite_gated_assets ORDER BY id",
      )
      .all();
  const asset = (slug) =>
    db
      .prepare(
        "SELECT required_stage,resource_url FROM suite_gated_assets WHERE asset_slug=?",
      )
      .get(slug);
  const slot = (id) =>
    db
      .prepare(
        "SELECT * FROM suite_booking_slots WHERE id=? AND is_active=1 AND current_bookings<max_bookings AND slot_start>?",
      )
      .get(id, Date.now());
  const rules = {
    suite_events: [
      "seats_booked",
      "max_capacity",
      "status='open' AND event_date>?",
    ],
    suite_booking_slots: [
      "current_bookings",
      "max_bookings",
      "is_active=1 AND slot_start>?",
    ],
  };
  db.exec(
    "CREATE TABLE IF NOT EXISTS suite_slot_meetings (meeting_id TEXT PRIMARY KEY, slot_id INTEGER NOT NULL)",
  );
  const rememberMeeting = (id, slot) =>
    db
      .prepare("INSERT INTO suite_slot_meetings VALUES (?,?)")
      .run(String(id), slot);
  const meetingSlot = (id) =>
    db
      .prepare("SELECT slot_id FROM suite_slot_meetings WHERE meeting_id=?")
      .get(String(id))?.slot_id;
  function reserve(table, id, amount = 1) {
    if (!Number.isSafeInteger(amount) || amount < 1)
      throw failure(400, "Invalid group size");
    if (!Object.hasOwn(rules, table)) throw failure(400, "Invalid inventory");
    const [used, max, open] = rules[table];
    return transaction(() => {
      const update = db.prepare(
        "UPDATE " +
          table +
          " SET " +
          used +
          "=" +
          used +
          "+? WHERE id=? AND " +
          open +
          " AND " +
          used +
          "+?<= " +
          max,
      );
      if (!update.run(amount, id, Date.now(), amount).changes)
        throw failure(409, "Unavailable");
      return () =>
        transaction(() =>
          db
            .prepare(
              "UPDATE " +
                table +
                " SET " +
                used +
                "=" +
                used +
                "-? WHERE id=? AND " +
                used +
                ">=?",
            )
            .run(amount, id, amount),
        );
    });
  }
  return {
    db,
    transaction,
    events,
    slots,
    assets,
    asset,
    slot,
    rememberMeeting,
    meetingSlot,
    reserve,
    close: () => db.close(),
  };
}
