import { noteAttribution } from "./attribution.js";
import { z } from "zod";
import { form, slug } from "./common.js";
import { failure } from "../src/app/functions/lib/hubspot-client.js";

export const schema = z.strictObject({
  ...form,
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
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
export function publicCatalog(env, settings) {
  if (!settings) return { prices: catalog(env) };
  const { tiers, addons, revision } = settings;
  return {
    tiers,
    addons,
    revision,
    prices: Object.fromEntries(
      [...tiers, ...addons].map((i) => [i.sku, i.price_cents]),
    ),
  };
}
export async function handle(
  { email, items, revision },
  api,
  env,
  store,
  hold,
  { settings, attribution } = {},
) {
  const { prices } = publicCatalog(env, settings);
  if (settings) {
    if (revision !== settings.revision) throw failure(409, "Catalog changed");
    if (
      !settings.tiers.some((x) => x.sku === items[0].sku) ||
      items
        .slice(1)
        .some(
          (i) =>
            i.quantity !== 1 || !settings.addons.some((x) => x.sku === i.sku),
        ) ||
      new Set(items.map((i) => i.sku)).size !== items.length
    )
      throw failure(400, "Invalid selection");
  }
  const pipeline = settings?.pipeline_id ?? env.DEAL_PIPELINE,
    dealstage = settings?.stage_id ?? env.DEAL_STAGE;
  if (!Object.keys(prices).length || !dealstage || !pipeline)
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
    ...attribution,
    suite_last_interaction_type: "quote",
    suite_quote_estimate: amount,
    suite_quote_summary: lines.join("\n"),
  });
  const deal = await api.createDeal(
    {
      dealname: "Service quote",
      amount,
      pipeline,
      dealstage,
    },
    contact.id,
  );
  await api.associated(
    "notes",
    {
      hs_timestamp: new Date().toISOString(),
      hs_note_body: lines.join("<br>") + noteAttribution(attribution),
    },
    deal.id,
    214,
  );
  return { amount };
}
