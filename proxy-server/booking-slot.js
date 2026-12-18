import { confirm } from "./confirmation.js";
import { noteAttribution } from "./attribution.js";
import { z } from "zod";
import { form, rowId } from "./common.js";
import { failure, crm } from "../src/app/functions/lib/hubspot-client.js";

export const schema = z.strictObject({
  ...form,
  rowId,
  party_size: z.int().min(1).max(1000000).optional(),
});
export const query = z.strictObject({
  date: z.iso.date().optional(),
  service: z.string().trim().min(1).max(100).optional(),
});
async function getOwner(email, api) {
  const { results: owners } = await api.request(
    "/crm/v3/owners/?" +
      (email ? "email=" + encodeURIComponent(email) : "limit=2"),
  );
  const owner = email
    ? owners.find((o) => o.email?.toLowerCase() === email.toLowerCase())
    : owners.length === 1
      ? owners[0]
      : null;
  return owner?.id;
}
// Read a window once per owner. Never cache capacity or use cached meetings for writes.
async function calendar(api, owner, start, end) {
  const meetings = [];
  let after;
  do {
    const page = await api.request(crm + "/meetings/search", "POST", {
      filterGroups: [
        {
          filters: [
            {
              propertyName: "hubspot_owner_id",
              operator: "EQ",
              value: String(owner),
            },
            {
              propertyName: "hs_meeting_start_time",
              operator: "LT",
              value: String(end),
            },
            {
              propertyName: "hs_meeting_end_time",
              operator: "GT",
              value: String(start),
            },
          ],
        },
      ],
      properties: [
        "hs_meeting_start_time",
        "hs_meeting_end_time",
        "hs_meeting_outcome",
      ],
      limit: 200,
      after,
    });
    meetings.push(...page.results);
    after = page.paging?.next?.after;
  } while (after);
  return meetings;
}
function busy(store, slot, meetings) {
  const start = slot.slot_start,
    end = start + slot.duration_mins * 60000;
  return meetings.some(({ id, properties: p }) => {
    if (p?.hs_meeting_outcome === "CANCELED") return false;
    const a = Date.parse(p?.hs_meeting_start_time),
      b = Date.parse(p?.hs_meeting_end_time);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
    if (a >= end || b <= start) return false;
    return !(
      slot.max_bookings > 1 &&
      a === start &&
      b === end &&
      store.meetingSlot(id) === slot.id
    );
  });
}
export function schedule(api, env, store) {
  let cache;
  async function load(rows) {
    const groups = new Map(),
      free = new Set();
    for (const row of rows) {
      const v = store.slot(row.rowId);
      if (!v) continue;
      const key = v.owner_email || env.BOOKING_OWNER_EMAIL || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    }
    for (const [email, slots] of groups) {
      const owner = await getOwner(email, api);
      if (!owner) continue;
      const meetings = await calendar(
        api,
        owner,
        Math.min(...slots.map((v) => v.slot_start)),
        Math.max(...slots.map((v) => v.slot_start + v.duration_mins * 60000)),
      );
      for (const v of slots)
        if (!busy(store, v, meetings)) free.add(String(v.id));
    }
    return free;
  }
  return {
    clear() {
      cache = null;
    },
    async list(input) {
      if (!env.PRIVATE_APP_ACCESS_TOKEN) return store.slots(input);
      if (!cache || cache.until < Date.now()) {
        const pending = load(store.slots());
        cache = { pending, until: Date.now() + 15000 };
        pending.catch(() => {
          if (cache?.pending === pending) cache = null;
        });
      }
      const free = await cache.pending;
      return store.slots(input).filter((row) => free.has(row.rowId));
    },
  };
}
export async function handle(
  { rowId, email, party_size = 1 },
  api,
  env,
  store,
  hold,
  { attribution, settings, mailTransport },
) {
  if (settings && party_size > settings.party_limit)
    throw failure(400, "Group limit exceeded");
  const v = store.slot(rowId);
  if (!v || v.current_bookings + party_size > v.max_bookings)
    throw failure(409, "Slot unavailable");
  const owner = await getOwner(v.owner_email || env.BOOKING_OWNER_EMAIL, api);
  if (!owner) throw failure(409, "Unknown owner");
  const slot = {
    owner,
    start: v.slot_start,
    end: v.slot_start + v.duration_mins * 60000,
  };
  if (busy(store, v, await calendar(api, owner, slot.start, slot.end)))
    throw failure(409, "Owner unavailable");
  hold(store.reserve("suite_booking_slots", rowId, party_size));
  const start = new Date(slot.start).toISOString();
  const contact = await api.upsert(email, {
    ...attribution,
    suite_last_interaction_type: "booking",
    suite_next_booking_datetime: start,
    suite_booking_service: v.service_name,
  });
  const meeting = await api.associated(
    "meetings",
    {
      hs_timestamp: start,
      hs_meeting_start_time: start,
      hs_meeting_end_time: new Date(slot.end).toISOString(),
      hs_meeting_title: v.service_name,
      hs_meeting_body:
        "Attendees: " + party_size + noteAttribution(attribution),
      hubspot_owner_id: slot.owner,
    },
    contact.id,
    200,
  );
  store.rememberMeeting(meeting.id, rowId);
  const service = v.service_name
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  await api.associated(
    "notes",
    {
      hs_timestamp: new Date().toISOString(),
      hs_note_body:
        `Booked ${service} for ${start} (${v.duration_mins} minutes). Slot #${rowId}. Attendees: ${party_size}.` +
        noteAttribution(attribution),
      hubspot_owner_id: slot.owner,
    },
    contact.id,
    202,
  );
  return {
    booked: true,
    start,
    party_size,
    ...(await confirm(env, mailTransport, email, "booking", {
      id: rowId,
      start: slot.start,
      title: v.service_name,
      minutes: v.duration_mins,
      description: "Attendees: " + party_size,
    })),
  };
}
