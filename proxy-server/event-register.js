import { z } from "zod";
import { form, rowId, append } from "./common.js";
export const schema = z.strictObject({ ...form, rowId });
export async function handle({ email, rowId }, api, env, store, hold) {
  const existing = await api.contact(email);
  if (
    !existing?.properties.suite_registered_events?.split(";").includes(rowId)
  ) {
    hold(store.reserve("suite_events", rowId));
    await api.upsert(email, (p) => ({
      suite_last_interaction_type: "event",
      suite_registered_events: append(p.suite_registered_events, rowId),
    }));
  }
  return { registered: true };
}
