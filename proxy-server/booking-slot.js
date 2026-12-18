import { z } from "zod";
import { form, rowId } from "./common.js";
import { failure, crm } from "../src/app/functions/lib/hubspot-client.js";

export const schema = z.strictObject({ ...form, rowId });
export const query = z.strictObject({
  date: z.iso.date().optional(),
  service: z.string().trim().min(1).max(100).optional(),
});
async function availability(v, api) {
  const start = Number(v.slot_start);
  const end = start + Number(v.duration_mins) * 60000;
  if (!(end > start)) throw failure(409, "Incomplete slot");
  const email = v.owner_email;
  const { results: owners } = await api.request(
    "/crm/v3/owners/?" +
      (email ? "email=" + encodeURIComponent(email) : "limit=2"),
  );
  const owner = email
    ? owners.find((o) => o.email?.toLowerCase() === email.toLowerCase())
    : owners.length === 1
      ? owners[0]
      : null;
  if (!owner) throw failure(409, "Unknown owner");
  const { results } = await api.request(crm + "/meetings/search", "POST", {
    filterGroups: [
      {
        filters: [
          {
            propertyName: "hubspot_owner_id",
            operator: "EQ",
            value: String(owner.id),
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
    limit: 1,
  });
  return { busy: results.length > 0, start, end, owner: owner.id };
}
export async function handle({ rowId, email }, api, env, store, hold) {
  const v = store.slot(rowId);
  if (!v) throw failure(409, "Slot unavailable");
  const slot = await availability(
    { ...v, owner_email: v.owner_email || env.BOOKING_OWNER_EMAIL },
    api,
  );
  if (slot.busy) throw failure(409, "Owner unavailable");
  hold(store.reserve("suite_booking_slots", rowId));
  const start = new Date(slot.start).toISOString();
  const contact = await api.upsert(email, {
    suite_last_interaction_type: "booking",
    suite_next_booking_datetime: start,
    suite_booking_service: v.service_name,
  });
  await api.associated(
    "meetings",
    {
      hs_timestamp: start,
      hs_meeting_start_time: start,
      hs_meeting_end_time: new Date(slot.end).toISOString(),
      hs_meeting_title: v.service_name,
      hubspot_owner_id: slot.owner,
    },
    contact.id,
    200,
  );
  const service = v.service_name
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  await api.associated(
    "notes",
    {
      hs_timestamp: new Date().toISOString(),
      hs_note_body: `Booked ${service} for ${start} (${v.duration_mins} minutes). Slot #${rowId}.`,
      hubspot_owner_id: slot.owner,
    },
    contact.id,
    202,
  );
  return { booked: true, start };
}
