import { z } from "zod";
import { form, slug } from "./common.js";
import { failure } from "../src/app/functions/lib/hubspot-client.js";

export const schema = z.strictObject({
  ...form,
  items: z
    .array(
      z.strictObject({
        sku: slug,
        quantity: z.int().min(1).max(1000),
      }),
    )
    .min(1)
    .max(30),
});
export function catalog(env) {
  const prices = JSON.parse(env.QUOTE_PRICES_CENTS || "{}");
  return Object.keys(prices).length
    ? z.record(slug, z.int().min(0).max(1e9)).parse(prices)
    : { crm_audit: 35000, pipeline_setup: 90000, team_training: 25000 };
}
export async function handle({ email, items }, api, env) {
  const prices = catalog(env);
  if (!Object.keys(prices).length || !env.DEAL_STAGE || !env.DEAL_PIPELINE)
    throw failure(503, "Configure prices and deal stage");
  let cents = 0;
  const lines = items.map(({ sku, quantity }) => {
    const price = prices[sku];
    if (!Number.isSafeInteger(price) || price < 0 || price > 1e9)
      throw failure(400, "Unknown SKU");
    cents += price * quantity;
    return (
      sku + " x " + quantity + " = " + ((price * quantity) / 100).toFixed(2)
    );
  });
  const amount = (cents / 100).toFixed(2);
  const contact = await api.upsert(email, {
    suite_last_interaction_type: "quote",
    suite_quote_estimate: amount,
    suite_quote_summary: lines.join("\n"),
  });
  const deal = await api.createDeal(
    {
      dealname: "Service quote",
      amount,
      pipeline: env.DEAL_PIPELINE,
      dealstage: env.DEAL_STAGE,
    },
    contact.id,
  );
  await api.associated(
    "notes",
    {
      hs_timestamp: new Date().toISOString(),
      hs_note_body: lines.join("<br>"),
    },
    deal.id,
    214,
  );
  return { amount };
}
