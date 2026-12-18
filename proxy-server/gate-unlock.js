import { resource } from "./sample-resources.js";
import { z } from "zod";
import { form, slug, append } from "./common.js";
import { failure } from "../src/app/functions/lib/hubspot-client.js";
export const schema = z.strictObject({
  ...form,
  asset: slug,
  expires: z.int(),
  proof: z.string().regex(/^[a-f0-9]{64}$/),
});
export const stages = [
  "subscriber",
  "lead",
  "marketingqualifiedlead",
  "salesqualifiedlead",
  "opportunity",
  "customer",
  "evangelist",
];
export async function handle(
  { email, asset, expires, proof },
  api,
  env,
  store,
  attribution = {},
) {
  const secret = env.GATE_SIGNING_SECRET;
  if (!secret || secret.length < 32)
    throw failure(503, "Missing gate configuration");
  const deny = failure(403, "Access denied");
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + 900) throw deny;
  const encode = (s) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey(
    "raw",
    encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signature = Uint8Array.from(proof.match(/../g), (h) => parseInt(h, 16));
  if (
    !(await crypto.subtle.verify(
      "HMAC",
      key,
      signature,
      encode(JSON.stringify([email, asset, expires])),
    ))
  )
    throw deny;
  const v = store.asset(asset);
  if (!v || (v.required_stage && !stages.includes(v.required_stage)))
    throw deny;
  function verify(p) {
    if (
      p.email?.toLowerCase() !== email ||
      (v.required_stage &&
        stages.indexOf(p.lifecyclestage) < stages.indexOf(v.required_stage))
    )
      throw deny;
  }
  const contact = await api.contact(email);
  if (contact) verify(contact.properties);
  // A signed invitation may create a subscriber, never promote an existing visitor.
  else if (v.required_stage && v.required_stage !== "subscriber") throw deny;
  const url = new URL(v.resource_url);
  if (url.protocol !== "https:" || url.username || url.password) throw deny;
  if (
    Object.keys(attribution).length ||
    !contact?.properties.suite_unlocked_assets?.split(";").includes(asset)
  ) {
    const saved = await api.upsert(email, (p, existing) => {
      if (existing) verify(p);
      else if (contact) throw deny;
      return {
        ...(!existing && { lifecyclestage: "subscriber" }),
        ...attribution,
        suite_last_interaction_type: "gated_content",
        suite_unlocked_assets: append(p.suite_unlocked_assets, asset),
      };
    });
    if (!saved?.id) throw deny;
  }
  return resource(url);
}
