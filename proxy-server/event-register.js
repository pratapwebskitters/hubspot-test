import { confirm } from "./confirmation.js";
import { failure } from "../src/app/functions/lib/hubspot-client.js";
import { z } from "zod";
import { form, rowId, append } from "./common.js";
export const schema = z.strictObject({ ...form, rowId });
export async function handle(
  { email, rowId },
  api,
  env,
  store,
  hold,
  { attribution, settings, mailTransport },
) {
  const row = store.db
    .prepare("SELECT * FROM suite_events WHERE id=?")
    .get(rowId);
  if (!row) throw failure(409, "Unknown event");
  const existing = await api.contact(email);
  if (
    !existing?.properties.suite_registered_events?.split(";").includes(rowId)
  ) {
    hold(store.reserve("suite_events", rowId));
    await api.upsert(email, (p) => ({
      ...attribution,
      suite_last_interaction_type: "event",
      suite_registered_events: append(p.suite_registered_events, rowId),
    }));
  }
  return {
    registered: true,
    ...(await confirm(env, mailTransport, email, "event", {
      id: rowId,
      title: row.event_title,
      start: row.event_date,
      minutes: settings?.duration_minutes ?? 60,
      location: row.location_or_url,
      description: "Pmorix event registration",
    })),
  };
}
