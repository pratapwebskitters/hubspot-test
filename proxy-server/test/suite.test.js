import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import { createApp, runtime } from "../server.js";
import { client } from "../../src/app/functions/lib/hubspot-client.js";
import { provision } from "../../scripts/provision-hubdb-and-crm.js";
const email = "test@example.com";
const json = Response.json.bind(Response);
import { openStore } from "../db/sqlite-store.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
async function setup(t, transport, env = {}) {
  const app = createApp(
    { PRIVATE_APP_ACCESS_TOKEN: "mock", ...env },
    ":memory:",
    transport,
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    app.locals.store.close();
  });
  return (path, input, origin = "http://localhost:5173") =>
    fetch("http://127.0.0.1:" + server.address().port + "/api/" + path, {
      method: input ? "POST" : "GET",
      headers: {
        origin,
        "Content-Type": "application/json",
        "Idempotency-Key": "request_1",
      },
      body: JSON.stringify(input),
    });
}
test("Railway health probes do not call HubSpot or expose credentials", async (t) => {
  let calls = 0;
  const get = await setup(t, () => {
    calls++;
  });
  const response = await get("health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true, configured: true });
  assert.equal(calls, 0);
});

test("origin, honeypot, payload and signed gate checks run before CRM access", async (t) => {
  let calls = 0;
  const post = await setup(
    t,
    () => {
      calls++;
    },
    { GATE_SIGNING_SECRET: "x".repeat(32) },
  );
  assert.equal(
    (await post("event-register", { email, rowId: "1" }, "https://bad.example"))
      .status,
    403,
  );
  assert.equal(
    (await post("event-register", { email, rowId: "1", website: "bot" }))
      .status,
    400,
  );
  assert.equal((await post("quote-submit", { email, amount: 1 })).status, 400);
  assert.equal(
    (
      await post("gate-unlock", {
        email,
        asset: "book",
        expires: Math.floor(Date.now() / 1000) + 100,
        proof: "0".repeat(64),
      })
    ).status,
    403,
  );
  assert.equal(calls, 0);
});
test("server-priced quote is associated once, retries replay and changed payload fails", async (t) => {
  const log = [];
  const post = await setup(
    t,
    async (url, o) => {
      log.push([url.split("/").pop(), JSON.parse(o.body)]);
      return json(url.endsWith("/search") ? { results: [] } : { id: "5" });
    },
    {
      QUOTE_PRICES_CENTS: '{"basic":1050}',
      DEAL_STAGE: "test",
      DEAL_PIPELINE: "default",
    },
  );
  const data = { email, items: [{ sku: "basic", quantity: 2 }] };
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await post("quote-submit", data)).json(), {
      amount: "21.00",
    });
  data.items[0].quantity++;
  assert.equal((await post("quote-submit", data)).status, 409);
  assert.deepEqual(
    log.map((x) => x[0]),
    ["search", "contacts", "deals", "notes"],
  );
  assert.equal(log[2][1].associations[0].to.id, "5");
});
test("signed known contact still requires the correct lifecycle stage", async (t) => {
  const secret = "x".repeat(32),
    asset = "retention-study",
    expires = Math.floor(Date.now() / 1000) + 100;
  let lifecyclestage = "lead";
  const post = await setup(
    t,
    async (url, opts) => {
      if (url.endsWith("/search"))
        return json({
          results: [{ id: "3", properties: { email, lifecyclestage } }],
        });
      if (opts.method === "PATCH") return json({ id: "3" });
      throw Error("Unexpected API");
    },
    { GATE_SIGNING_SECRET: secret },
  );
  const proof = createHmac("sha256", secret)
    .update(JSON.stringify([email, asset, expires]))
    .digest("hex");
  const input = { email, asset, expires, proof };
  assert.equal((await post("gate-unlock", input)).status, 403);
  lifecyclestage = "customer";
  const granted = await (await post("gate-unlock", input)).json();
  assert.match(granted.sample, /retention playbook/);
  assert.equal(granted.url, undefined);
});
test("booking associates the owner and contact and replays without a second meeting", async (t) => {
  const writes = [];
  const post = await setup(t, async (url, options) => {
    if (url.includes("/owners/"))
      return json({ results: [{ email, id: "7" }] });
    if (url.endsWith("/meetings/search")) return json({ results: [] });
    if (url.endsWith("/contacts/search"))
      return json({ results: [{ id: "9", properties: { email } }] });
    writes.push([url.split("/").pop(), JSON.parse(options.body || "{}")]);
    return json({ id: "9" });
  });
  for (let i = 0; i < 2; i++) {
    const res = await post("booking-slot", { email, rowId: "1" });
    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get("access-control-allow-origin"),
      "http://localhost:5173",
    );
  }
  assert.equal((await (await post("booking-slot")).json()).slots.length, 2);
  assert.deepEqual(
    writes.map(([name]) => name),
    ["9", "meetings", "notes"],
  );
  assert.equal(writes[1][1].properties.hubspot_owner_id, "7");
  assert.equal(writes[1][1].associations[0].to.id, "9");
  assert.equal(writes[2][1].associations[0].to.id, "9");
  assert.equal(writes[2][1].associations[0].types[0].associationTypeId, 202);
  assert.match(writes[2][1].properties.hs_note_body, /CRM audit/);
});

test("CRM-only provisioning never requests HubDB", async () => {
  const created = [];
  await provision(
    async (path, method, body) => {
      assert.ok(path.startsWith("/crm/v3/properties/contacts"));
      if (method !== "POST") throw { status: 404 };
      created.push(body.name);
      return body;
    },
    false,
    () => {},
  );
  assert.equal(created.length, 14);
  assert.equal(created[0], "cms_suite_activity");
});

test("two connections enforce last seat, slot, closed status and persistent seed counts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "suite-"));
  const path = join(dir, "inventory.sqlite");
  const a = openStore(path),
    b = openStore(path);
  t.after(() => {
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true });
  });
  a.db.exec("UPDATE suite_events SET seats_booked=max_capacity-1 WHERE id=1");
  a.reserve("suite_events", "1");
  assert.throws(() => b.reserve("suite_events", "1"), { status: 409 });
  assert.throws(() => b.reserve("suite_events", "3"), { status: 409 });
  b.reserve("suite_booking_slots", "1");
  assert.throws(() => a.reserve("suite_booking_slots", "1"), { status: 409 });
  b.db.exec("UPDATE suite_booking_slots SET is_active=0 WHERE id=2");
  assert.throws(() => a.reserve("suite_booking_slots", "2"), { status: 409 });
  const reopened = openStore(path);
  assert.equal(reopened.events()[0].remaining, 0);
  assert.equal(reopened.events().length, 3);
  assert.equal(reopened.slots().length, 1);
  reopened.close();
});
test("public lists work offline and omit URLs and owner emails", async (t) => {
  const get = await setup(
    t,
    () => {
      throw Error("unexpected transport");
    },
    { PRIVATE_APP_ACCESS_TOKEN: "" },
  );
  const { assets } = await (await get("gated-assets")).json();
  assert.equal(assets.length, 3);
  assert.doesNotMatch(JSON.stringify(assets), /resource_url|https:/);
  const { slots } = await (await get("booking-slot")).json();
  assert.equal(slots.length, 3);
  assert.equal(slots[0].owner_email, undefined);
  const date = new Date(slots[0].start).toISOString().slice(0, 10);
  assert.equal(
    (
      await (
        await get("booking-slot?date=" + date + "&service=CRM%20audit")
      ).json()
    ).slots.length,
    2,
  );
  assert.equal((await get("booking-slot?date=invalid")).status, 400);
  assert.equal((await (await get("events")).json()).events.length, 3);
  assert.equal(
    (await (await get("quote-catalog")).json()).prices.crm_audit,
    35000,
  );
});
test("simultaneous duplicate registration updates the Contact and SQLite once", async (t) => {
  const writes = [];
  const post = await setup(t, async (url, opts) => {
    if (url.endsWith("/contacts/search"))
      return json({
        results: [{ id: "9", properties: { suite_registered_events: "7" } }],
      });
    assert.equal(opts.method, "PATCH");
    writes.push(JSON.parse(opts.body).properties);
    return json({ id: "9" });
  });
  const body = { email, rowId: "1" };
  const res = await Promise.all([
    post("event-register", body),
    post("event-register", body),
  ]);
  assert.deepEqual(
    res.map((r) => r.status),
    [200, 200],
  );
  assert.deepEqual(writes, [
    { suite_last_interaction_type: "event", suite_registered_events: "7;1" },
  ]);
  assert.equal((await (await post("events")).json()).events[0].remaining, 7);
  assert.equal(
    (await post("event-register", { email, rowId: "3" })).status,
    409,
  );
});
test("explicit CRM rejection releases a seat, uncertain writes remain pending", async (t) => {
  let status = 403;
  const post = await setup(t, async (url) =>
    url.endsWith("/search")
      ? json({ results: [] })
      : new Response("", { status }),
  );
  const submit = () => post("event-register", { email, rowId: "1" });
  const count = async () =>
    (await (await post("events")).json()).events[0].remaining;
  assert.equal((await submit()).status, 502);
  assert.equal(await count(), 8);
  status = 500;
  assert.equal((await submit()).status, 502);
  assert.equal((await submit()).status, 409);
  assert.equal(await count(), 7);
});

test("Railway requires durable storage and listens on the assigned port", () => {
  const env = { RAILWAY_SERVICE_ID: "test", PORT: "8080", DATA_DIR: "/data" };
  assert.throws(() => runtime(env), /persistent Railway volume/);
  assert.deepEqual(runtime({ ...env, RAILWAY_VOLUME_MOUNT_PATH: "/data" }), {
    host: "0.0.0.0",
    port: 8080,
    file: "/data/requests.sqlite",
  });
  assert.equal(runtime({}).host, "localhost");
});

test("two customers racing for one slot produce one meeting, one note and one conflict", async (t) => {
  const writes = [];
  const post = await setup(t, async (url, o) => {
    if (url.includes("/owners/"))
      return json({ results: [{ id: "1", email }] });
    if (url.endsWith("/search")) return json({ results: [] });
    writes.push(url.split("/").pop());
    return json({ id: "110" });
  });
  const results = await Promise.all(
    [email, "second@example.com"].map((email) =>
      post("booking-slot", { email, rowId: "2" }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(writes, ["contacts", "meetings", "notes"]);
  assert.ok(
    !(await (await post("booking-slot")).json()).slots.some(
      (s) => s.rowId === "2",
    ),
  );
});
test("calendar conflict leaves capacity untouched", async (t) => {
  const post = await setup(t, async (url) =>
    json({ results: [{ id: "7", email }] }),
  );
  assert.equal((await post("booking-slot", { email, rowId: "1" })).status, 409);
  assert.equal((await (await post("booking-slot")).json()).slots.length, 0);
});
test("a signed subscriber invite creates a contact once, appends slugs and rejects replay for another identity", async (t) => {
  const key = "signed-test-key-".repeat(3);
  const asset = "automation-preview";
  const expires = Math.floor(Date.now() / 1000) + 600;
  const proof = createHmac("sha256", key)
    .update(JSON.stringify([email, asset, expires]))
    .digest("hex");
  const payload = { email, asset, expires, proof };
  let contact,
    creates = 0,
    updates = 0;
  const post = await setup(
    t,
    async (url, o) => {
      if (url.endsWith("/search"))
        return json({ results: contact ? [contact] : [] });
      const { properties } = JSON.parse(o.body);
      if (o.method === "PATCH") {
        updates++;
        Object.assign(contact.properties, properties);
      } else {
        creates++;
        contact = { id: "10", properties };
      }
      return json(contact);
    },
    { GATE_SIGNING_SECRET: key },
  );
  for (const change of [
    { email: "second@example.com" },
    { asset: "pipeline-guide" },
    { expires: expires - 1000 },
  ]) {
    const r = await post("gate-unlock", { ...payload, ...change });
    assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), /https:/);
  }
  assert.equal(creates, 0);
  for (let i = 0; i < 2; i++)
    assert.equal((await post("gate-unlock", payload)).status, 200);
  assert.equal(creates, 1);
  assert.equal(updates, 0);
  assert.equal(contact.properties.suite_unlocked_assets, asset);
  assert.equal(contact.properties.lifecyclestage, "subscriber");
  contact.properties.suite_unlocked_assets = "guide";
  assert.equal((await post("gate-unlock", payload)).status, 200);
  assert.equal(
    contact.properties.suite_unlocked_assets,
    "guide;automation-preview",
  );
  assert.equal(updates, 1);
});

test("real resource URLs stay private until Contact verification and CRM update succeed", async (t) => {
  const app = createApp(
    { PRIVATE_APP_ACCESS_TOKEN: "mock", GATE_SIGNING_SECRET: "x".repeat(32) },
    ":memory:",
    async (url, o) => {
      if (url.endsWith("/search"))
        return json({
          results: [{ id: "1", properties: { email, lifecyclestage: "lead" } }],
        });
      assert.equal(o.method, "PATCH");
      assert.equal(
        JSON.parse(o.body).properties.suite_unlocked_assets,
        "pipeline-guide",
      );
      return json({ id: "1" });
    },
  );
  const { store } = app.locals;
  const url = "https://files.example.org/guide.pdf";
  store.db
    .prepare("UPDATE suite_gated_assets SET resource_url=? WHERE id=1")
    .run(url);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.close();
  });
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  assert.ok(!(await (await fetch(base + "gated-assets")).text()).includes(url));
  const asset = "pipeline-guide",
    expires = Math.floor(Date.now() / 1000) + 120;
  const proof = createHmac("sha256", "x".repeat(32))
    .update(JSON.stringify([email, asset, expires]))
    .digest("hex");
  const res = await fetch(base + "gate-unlock", {
    method: "POST",
    headers: {
      origin: "http://localhost:5173",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, asset, expires, proof }),
  });
  assert.deepEqual(await res.json(), { url });
});

async function adminFixture(t, key = "k".repeat(64)) {
  const app = createApp({ ADMIN_API_KEY: key }, ":memory:", () =>
    assert.fail("No CRM writes"),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    app.locals.store.close();
  });
  const root = "http://127.0.0.1:" + server.address().port;
  return {
    root,
    store: app.locals.store,
    request: (path, method = "GET", data, extra = {}) =>
      fetch(root + "/api/admin/" + path, {
        method,
        headers: {
          "x-admin-key": key,
          "Content-Type": "application/json",
          ...extra,
        },
        body: JSON.stringify(data),
      }),
  };
}
test("admin fails closed and keeps private data out of the shell and CMS", async (t) => {
  const disabled = await adminFixture(t, "");
  assert.equal((await disabled.request("events")).status, 503);
  const { root, request } = await adminFixture(t);
  const shell = await fetch(root + "/admin");
  assert.equal(shell.status, 200);
  assert.match(
    shell.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  assert.doesNotMatch(await shell.text(), /kkkkkkkk|example.com\/resources/);
  for (const path of ["events", "booking-slots", "gated-assets"]) {
    for (const method of ["GET", "POST", "PUT", "DELETE"]) {
      const res = await fetch(root + "/api/admin/" + path, {
        method,
        headers: method === "GET" ? {} : { "x-admin-key": "wrong" },
      });
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }
  }
  const privateData = await request("gated-assets");
  assert.equal(privateData.headers.get("access-control-allow-origin"), null);
  assert.match(await privateData.text(), /resource_url/);
  assert.doesNotMatch(
    await (await fetch(root + "/api/gated-assets")).text(),
    /resource_url/,
  );
});
const future = Date.now() + 86400000;
for (const [path, record, change] of [
  [
    "events",
    {
      event_slug: "lab",
      event_title: "Lab",
      event_date: future,
      location_or_url: "Online",
      max_capacity: 5,
      seats_booked: 4,
    },
    { seats_booked: 0 },
  ],
  [
    "booking-slots",
    {
      slot_code: "course",
      service_name: "Class",
      slot_start: future,
      duration_mins: 45,
      current_bookings: 1,
    },
    { current_bookings: 0 },
  ],
  [
    "gated-assets",
    {
      asset_slug: "guide",
      title: "Guide",
      summary: "Learn",
      resource_url: "https://example.org/doc",
      category: "whitepaper",
      required_stage: "lead",
    },
    { title: "Edited" },
  ],
]) {
  test("admin CRUD and stale update protection: " + path, async (t) => {
    const { request } = await adminFixture(t);
    const created = await request(path, "POST", record);
    assert.equal(created.status, 201);
    const { id, revision } = await created.json();
    assert.equal((await request(path, "POST", record)).status, 409);
    const pre = { "If-Match": '"' + revision + '"' };
    const updated = await request(path + "/" + id, "PUT", change, pre);
    assert.equal(updated.status, 200);
    const saved = await updated.json();
    for (const k in change) assert.equal(saved[k], change[k]);
    assert.equal(
      (await request(path + "/" + id, "DELETE", undefined, pre)).status,
      409,
    );
    assert.deepEqual(await (await request(path + "/" + id)).json(), saved);
    assert.equal((await request(path, "DELETE", { id })).status, 200);
    assert.equal((await request(path + "/" + id)).status, 404);
    const next = await (await request(path, "POST", record)).json();
    assert.ok(next.id > id);
  });
}
test("admin rejects unsafe links, invalid capacities, unknown fields and stages", async (t) => {
  const { request } = await adminFixture(t);
  for (const [path, data] of [
    ["events", { max_capacity: 1 }],
    ["events", { status: "junk" }],
    ["booking-slots", { current_bookings: -1 }],
    ["booking-slots", { owner_email: "bad" }],
    ["gated-assets", { resource_url: "javascript:alert(1)" }],
    ["gated-assets", { required_stage: "all" }],
    ["events", { unexpected: 1 }],
  ]) {
    assert.equal((await request(path, "PUT", { id: 1, ...data })).status, 400);
  }
});
test("a public reservation prevents stale admin resets and deletes", async (t) => {
  const { store, request } = await adminFixture(t);
  const old = await (await request("events/1")).json();
  store.reserve("suite_events", 1);
  const headers = { "If-Match": '"' + old.revision + '"' };
  assert.equal(
    (await request("events/1", "PUT", { seats_booked: 0 }, headers)).status,
    409,
  );
  assert.equal(
    (await request("events/1", "DELETE", undefined, headers)).status,
    409,
  );
  assert.equal(
    (await (await request("events/1")).json()).seats_booked,
    old.seats_booked + 1,
  );
});

async function phaseFive(
  t,
  transport,
  mail = async () => json({}),
  overrides = {},
  cms,
) {
  const app = createApp(
    {
      SESSION_SECRET: "s".repeat(64),
      PRIVATE_APP_ACCESS_TOKEN: "mock",
      RESEND_API_KEY: "mock",
      RESEND_FROM: "access@example.com",
      ...overrides,
    },
    ":memory:",
    transport,
    mail,
    cms,
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    app.locals.store.close();
  });
  const request = (route, input, cookie = "", headers = {}) =>
    fetch("http://127.0.0.1:" + server.address().port + "/api/" + route, {
      method: input ? "POST" : "GET",
      headers: {
        origin: "http://localhost:5173",
        cookie,
        ...headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
  return { request, store: app.locals.store };
}
test("unverified submissions remember only the typed email, never CRM fields or resources", async (t) => {
  const { request } = await phaseFive(t, async (url) =>
    url.endsWith("/search")
      ? json({
          results: [
            {
              id: "12",
              properties: {
                email,
                firstname: "Private",
                lifecyclestage: "customer",
              },
            },
          ],
        })
      : json({ id: "12" }),
  );
  const res = await request("event-register", { email, rowId: "1" });
  const cookie = res.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^suite_session=/);
  assert.deepEqual(
    await (await request("session/profile", undefined, cookie)).json(),
    { email, verified: false, delivery: true },
  );
  assert.equal(
    (await request("gate-unlock", { email, asset: "retention-study" }, cookie))
      .status,
    403,
  );
});
test("single-use email verification, progressive fields, returning visitor, stage downgrade and logout", async (t) => {
  let record, code;
  const { request, store } = await phaseFive(
    t,
    async (url, o) => {
      if (url.endsWith("/search"))
        return json({ results: record ? [record] : [] });
      if (o.method === "POST")
        record = { id: "33", properties: JSON.parse(o.body).properties };
      if (o.method === "PATCH")
        Object.assign(record.properties, JSON.parse(o.body).properties);
      return json(record);
    },
    async (url, o) => {
      assert.equal(url, "https://api.resend.com/emails");
      const data = JSON.parse(o.body);
      assert.deepEqual(data.to, [email]);
      code = data.text.match(/\d{6}/)[0];
      return json({ id: "mail" });
    },
  );
  const start = await request("session/start", { email });
  assert.equal(start.status, 200);
  assert.ok(code);
  assert.ok(!(await start.text()).includes(code));
  assert.equal((await request("session/start", { email })).status, 429);
  const payload = { email, firstname: "Asha", code };
  assert.equal(
    (await request("session/verify", { ...payload, code: "000000" })).status,
    403,
  );
  assert.equal(record, undefined);
  const verified = await request("session/verify", payload);
  assert.equal(verified.status, 200);
  assert.equal(
    verified.headers.get("access-control-allow-credentials"),
    "true",
  );
  const header = verified.headers.get("set-cookie");
  for (const attr of ["HttpOnly", "Secure", "Partitioned", "SameSite=None"])
    assert.ok(header.includes(attr));
  const cookie = header.split(";")[0];
  assert.equal((await request("session/verify", payload)).status, 403);
  const profile = async (token = cookie) =>
    (await request("session/profile", undefined, token)).json();
  assert.equal((await profile(cookie + "x")).verified, false);
  assert.equal((await profile()).firstname, "Asha");
  const gate = (asset, extra = {}) =>
    request("gate-unlock", { email, asset, ...extra }, cookie);
  assert.ok((await (await gate("automation-preview")).json()).sample);
  assert.equal((await gate("pipeline-guide")).status, 403);
  record.properties.lifecyclestage = "lead";
  record.properties.company = "Known";
  const missing = await (await gate("pipeline-guide")).json();
  assert.deepEqual(missing, { missing: ["jobtitle", "phone"] });
  assert.ok(
    (
      await (
        await gate("pipeline-guide", {
          company: "Ignored",
          jobtitle: "Sales",
          phone: "+1234567890",
        })
      ).json()
    ).sample,
  );
  const returning = await profile();
  assert.equal(returning.company, "Known");
  assert.equal(returning.phone, undefined);
  assert.deepEqual(
    returning.access.find((a) => a.asset === "pipeline-guide").missing,
    [],
  );
  assert.ok((await (await gate("pipeline-guide")).json()).sample);
  assert.equal(
    record.properties.suite_unlocked_assets,
    "automation-preview;pipeline-guide",
  );
  assert.equal(
    (await gate("pipeline-guide", { email: "victim@example.org" })).status,
    403,
  );
  record.properties.lifecyclestage = "subscriber";
  assert.equal((await gate("pipeline-guide")).status, 403);
  await request("session/logout", {}, cookie);
  assert.equal((await profile()).verified, false);
});
test("group capacity, simultaneous parties, calendar cache, conflict filtering and live POST recheck", async (t) => {
  const meetings = [],
    notes = [];
  let searches = 0;
  const { request, store } = await phaseFive(t, async (url, o) => {
    if (url.includes("/owners/"))
      return json({ results: [{ id: "2", email }] });
    if (url.endsWith("meetings/search")) {
      searches++;
      return json({ results: meetings });
    }
    if (url.endsWith("contacts/search")) return json({ results: [] });
    const { properties } = JSON.parse(o.body);
    if (url.endsWith("meetings")) {
      const m = { id: String(100 + meetings.length), properties };
      meetings.push(m);
      return json(m);
    }
    if (url.endsWith("notes")) notes.push(properties.hs_note_body);
    return json({ id: "10" });
  });
  store.db.exec("UPDATE suite_booking_slots SET max_bookings=5 WHERE id=1");
  const slots = async () =>
    (await (await request("booking-slot")).json()).slots;
  const book = (email, party_size, rowId = "1") =>
    request("booking-slot", { rowId, email, party_size });
  const start = store.slot("2").slot_start;
  meetings.push({
    id: "77",
    properties: {
      hs_meeting_start_time: new Date(start).toISOString(),
      hs_meeting_end_time: new Date(start + 600000).toISOString(),
    },
  });
  assert.deepEqual(
    (await slots()).map((s) => s.rowId),
    ["1", "3"],
  );
  await slots();
  assert.equal(searches, 1);
  assert.equal((await book(email, 0)).status, 400);
  assert.equal((await book(email, 1.5)).status, 400);
  assert.equal((await book(email, 6)).status, 409);
  const results = await Promise.all([
    book(email, 3),
    book("party@example.org", 3),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await slots())[0].remaining, 2);
  assert.match(meetings[1].properties.hs_meeting_body, /Attendees: 3/);
  assert.match(notes[0], /Attendees: 3/);
  assert.equal((await book("last@example.org", 2)).status, 200);
  assert.deepEqual(
    (await slots()).map((s) => s.rowId),
    ["3"],
  );
  const last = store.slot("3").slot_start;
  meetings.push({
    id: "99",
    properties: {
      hs_meeting_start_time: new Date(last).toISOString(),
      hs_meeting_end_time: new Date(last + 600000).toISOString(),
    },
  });
  assert.equal((await book(email, 1, "3")).status, 409);
  assert.equal(store.slot("3").current_bookings, 0);
});
test("release the entire party if the CRM rejects the first write", async (t) => {
  const { request, store } = await phaseFive(t, async (url) =>
    url.includes("/owners/")
      ? json({ results: [{ id: "2", email }] })
      : url.endsWith("/search")
        ? json({ results: [] })
        : json({}, { status: 400 }),
  );
  store.db.exec("UPDATE suite_booking_slots SET max_bookings=6 WHERE id=1");
  assert.equal(
    (await request("booking-slot", { email, party_size: 4, rowId: "1" }))
      .status,
    502,
  );
  assert.equal(store.slot("1").current_bookings, 0);
});
test("verification codes expire and lock after five failed attempts", async (t) => {
  let code;
  const { request, store } = await phaseFive(
    t,
    () => assert.fail("no CRM call"),
    async (_, o) => {
      code = JSON.parse(o.body).text.match(/\d{6}/)[0];
      return json({});
    },
  );
  await request("session/start", { email });
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await request("session/verify", { email, code: "000000" })).status,
      403,
    );
  assert.equal((await request("session/verify", { email, code })).status, 403);
  store.db.exec("UPDATE challenges SET expires=0");
  await request("session/start", { email });
  store.db.exec("UPDATE challenges SET expires=0");
  assert.equal((await request("session/verify", { email, code })).status, 403);
});
test("owner-only test mode rejects other addresses before contacting Resend", async (t) => {
  let sent = 0;
  const { request } = await phaseFive(
    t,
    () => assert.fail("no CRM call"),
    async () => {
      sent++;
      return json({});
    },
    { RESEND_FROM: "onboarding@resend.dev", RESEND_TEST_RECIPIENT: email },
  );
  const profile = await (await request("session/profile")).json();
  assert.deepEqual(profile, {
    verified: false,
    delivery: true,
    testMode: true,
  });
  assert.equal(
    (await request("session/start", { email: "other@example.com" })).status,
    403,
  );
  assert.equal(sent, 0);
  assert.equal((await request("session/start", { email })).status, 200);
  assert.equal(sent, 1);
});

import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { calendar } from "../confirmation.js";
import { attribution } from "../attribution.js";
import { parsePolicy } from "../module-policy.js";

const cmsOrigin = { SUITE_CMS_ORIGIN: "https://example.org" };
const cmsHTML = `<section class="suite-quote"
 data-pm-tiers='[{"sku":"premium","price_cents":12345,"display_name":"Plus &amp; Pro"}]'
 data-pm-addons='[{"sku":"extra","price_cents":555,"display_name":"Support"}]'
 data-pm-pipeline-id='"marketing"' data-pm-stage-id='"review"'></section>
 <section class="suite-event" data-pm-duration-minutes="90"></section>
 <section class="suite-booking" data-pm-party-limit="2"></section>
 <section class="suite-library" data-pm-company-rule='"all"' data-pm-phone-rule='"off"' data-pm-jobtitle-rule='"higher"'></section>`;
const source = async () => new Response(cmsHTML);
const tags = {
  utm_source: "news",
  utm_medium: "email",
  utm_campaign: "<launch>",
  utm_content: "hero",
  utm_term: "quote",
  referrer: "https://example.org/page",
};
const campaign = {
  "X-Suite-Attribution": encodeURIComponent(JSON.stringify(tags)),
};

test("published tier catalog rejects injected prices, stale prices, unknown IDs, extra tiers and duplicate add-ons", async (t) => {
  const writes = [];
  const { request } = await phaseFive(
    t,
    async (url, o) => {
      if (url.endsWith("/search")) return json({ results: [] });
      writes.push(JSON.parse(o.body).properties);
      return json({ id: "7" });
    },
    undefined,
    cmsOrigin,
    source,
  );
  const { revision, tiers } = await (await request("quote-catalog")).json();
  assert.equal(tiers[0].display_name, "Plus & Pro");
  const tier = { sku: "premium", quantity: 2 },
    addon = { sku: "extra", quantity: 1 };
  const quote = (body) =>
    request(
      "quote-submit",
      { email, items: [tier, addon], revision, ...body },
      "",
      { ...campaign, "Idempotency-Key": "testCatalog" },
    );
  for (const items of [
    [{ ...tier, price_cents: 0 }],
    [{ ...tier, sku: "unknown" }],
    [addon],
    [tier, tier],
    [tier, addon, addon],
    [tier, { ...addon, quantity: 2 }],
  ])
    assert.equal((await quote({ items })).status, 400);
  assert.equal((await quote({ stage_id: "closedwon" })).status, 400);
  assert.equal((await quote({ revision: "0".repeat(64) })).status, 409);
  assert.equal(writes.length, 0);
  assert.equal((await (await quote({})).json()).amount, "252.45");
  assert.equal(writes[0].suite_utm_source, "news");
  assert.equal(writes[1].pipeline, "marketing");
  assert.equal(writes[1].dealstage, "review");
  assert.match(writes[2].hs_note_body, /utm_campaign: &lt;launch&gt;/);
  assert.throws(() => parsePolicy(cmsHTML + cmsHTML, "quote"));
  assert.throws(() =>
    parsePolicy(cmsHTML.replace('"extra"', '"premium"'), "quote"),
  );
});
test("CMS first-touch attribution persists across pages and attaches to GET and POST", async () => {
  const script = readFileSync(
    new URL("../../src/cms/js/suite-api.js", import.meta.url),
    "utf8",
  );
  const saved = new Map(),
    headers = [];
  async function visit(search, referrer) {
    const root = {
      dataset: { api: "https://example.org/api" },
      querySelector: () => ({
        querySelector: () => ({}),
        elements: { email: { value: "" } },
      }),
    };
    const window = { addEventListener() {} };
    runInNewContext(script, {
      window,
      URL,
      URLSearchParams,
      location: { search },
      document: { referrer, querySelectorAll: () => [root] },
      sessionStorage: {
        getItem: (k) => saved.get(k),
        setItem: (k, v) => saved.set(k, v),
      },
      fetch: async (_, o) => {
        headers.push(o.headers);
        return json({});
      },
    });
    let request;
    window.SuiteAPI.mount("section", (args) => {
      request = args.request;
    });
    await request("events");
    await request("event-register", {});
  }
  await visit(
    "?" + new URLSearchParams({ ...tags, referrer: "ignored" }),
    tags.referrer + "?secret=removed#fragment",
  );
  await visit("?utm_source=late", "https://different.example.com");
  assert.equal(headers.length, 6);
  for (const h of headers)
    assert.deepEqual(
      JSON.parse(decodeURIComponent(h["X-Suite-Attribution"])),
      tags,
    );
  assert.throws(() =>
    attribution(encodeURIComponent('{"lifecyclestage":"customer"}')),
  );
});
test("calendar files use UTC, CRLF, escaped text and UTF-8 folds", () => {
  const ics = calendar({
    title: "🎯".repeat(48) + ",Test;demo\nEND:VEVENT",
    start: Date.UTC(2027, 0, 1, 23, 45),
    minutes: 45,
    location: "Main, Hall",
    description: "Training",
    uid: "test",
  });
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.match(ics, /DTSTART:20270101T234500Z\r\nDTEND:20270102T003000Z/);
  assert.equal(ics.split("\r\nEND:VEVENT").length, 2);
  assert.ok(
    ics.replaceAll("\r\n ", "").includes("\\,Test\\;demo\\nEND:VEVENT"),
  );
  assert.ok(ics.split("\r\n").every((s) => Buffer.byteLength(s) <= 75));
});
test("event and group booking return identical ICS attachments on replay, enforce editor limit and record campaign", async (t) => {
  const emails = [],
    writes = [];
  const { request, store } = await phaseFive(
    t,
    async (url, o) => {
      if (url.includes("/owners/"))
        return json({ results: [{ id: "7", email }] });
      if (url.endsWith("/search")) return json({ results: [] });
      writes.push(JSON.parse(o.body).properties);
      return json({ id: "98" });
    },
    async (_, o) => {
      emails.push(JSON.parse(o.body));
      return json({});
    },
    cmsOrigin,
    source,
  );
  store.db.exec("UPDATE suite_booking_slots SET max_bookings=5 WHERE id=1");
  const post = (route, extra) =>
    request(
      route,
      {
        email,
        rowId: "1",
        ...(route === "booking-slot" && { party_size: 2 }),
        ...extra,
      },
      "",
      campaign,
    );
  assert.equal((await post("booking-slot", { party_size: 3 })).status, 400);
  for (const route of ["event-register", "booking-slot"]) {
    const result = await (await post(route)).json();
    assert.equal(result.confirmation, "accepted");
    assert.equal((await (await post(route)).json()).ics, result.ics);
    assert.equal(
      Buffer.from(emails.at(-1).attachments[0].content, "base64").toString(),
      result.ics,
    );
    if (route === "event-register")
      assert.match(result.ics, /DTEND:\d{8}T113000Z/);
  }
  assert.equal(emails.length, 2);
  assert.ok(
    writes.every(
      (p) =>
        p.suite_utm_source === "news" ||
        /utm_source: news/.test(p.hs_meeting_body || p.hs_note_body),
    ),
  );
});
test("mail failure retains the seat and offers a calendar download", async (t) => {
  const { request, store } = await phaseFive(
    t,
    async (url) =>
      json(url.endsWith("search") ? { results: [] } : { id: "12" }),
    async () => new Response("", { status: 503 }),
  );
  const result = await (
    await request("event-register", { email, rowId: "1" })
  ).json();
  assert.equal(result.confirmation, "failed");
  assert.match(result.ics, /BEGIN:VEVENT/);
  assert.equal(store.events()[0].remaining, 7);
});
test("published profile rules apply on read and on unlock without overriding lifecycle restrictions", async (t) => {
  let code;
  const record = {
    id: "25",
    properties: { email, firstname: "Jo", lifecyclestage: "subscriber" },
  };
  const { request } = await phaseFive(
    t,
    async (url, o) => {
      if (url.endsWith("/search")) return json({ results: [record] });
      if (o.method === "PATCH")
        Object.assign(record.properties, JSON.parse(o.body).properties);
      return json(record);
    },
    async (_, o) => {
      code = JSON.parse(o.body).text.match(/\d{6}/)[0];
      return json({});
    },
    cmsOrigin,
    source,
  );
  await request("session/start", { email });
  const result = await request("session/verify", { email, code });
  const cookie = result.headers.get("set-cookie").split(";")[0];
  const access = (await result.json()).access;
  assert.deepEqual(
    access.find((a) => a.asset === "automation-preview").missing,
    ["company"],
  );
  assert.deepEqual(access.find((a) => a.asset === "pipeline-guide").missing, [
    "company",
    "jobtitle",
  ]);
  const body = { email, asset: "automation-preview" };
  assert.deepEqual(await (await request("gate-unlock", body, cookie)).json(), {
    missing: ["company"],
  });
  assert.equal(
    (
      await request(
        "gate-unlock",
        { ...body, company: "Example" },
        cookie,
        campaign,
      )
    ).status,
    200,
  );
  assert.equal(record.properties.suite_utm_campaign, tags.utm_campaign);
  assert.equal(
    (
      await request(
        "gate-unlock",
        { email, asset: "pipeline-guide", jobtitle: "Sales" },
        cookie,
      )
    ).status,
    403,
  );
});
