import { parse } from "parse5";
import { z } from "zod";
import { createHash } from "node:crypto";
import { slug } from "./common.js";
import { failure } from "../src/app/functions/lib/hubspot-client.js";

const item = z.object({
  sku: slug,
  display_name: z.string().trim().min(1).max(160),
  price_cents: z.int().min(0).max(1e9),
});
const rule = z.enum(["higher", "all", "off"]);
const schemas = {
  quote: z.object({
    tiers: z.array(item).min(1).max(25),
    addons: z
      .array(item)
      .max(25)
      .nullish()
      .transform((a) => a ?? []),
    pipeline_id: slug,
    stage_id: slug,
  }),
  event: z.object({ duration_minutes: z.int().min(1).max(1440) }),
  booking: z.object({ party_limit: z.int().min(1).max(1000000) }),
  library: z.object({
    company_rule: rule,
    jobtitle_rule: rule,
    phone_rule: rule,
  }),
};
export function parsePolicy(source, kind) {
  const matches = [];
  function walk(node) {
    if (
      node.tagName === "section" &&
      node.attrs.some(
        (a) =>
          a.name === "class" && a.value.split(/\s+/).includes("suite-" + kind),
      )
    )
      matches.push(node);
    node.childNodes?.forEach(walk);
  }
  walk(parse(source));
  if (matches.length !== 1)
    throw Error("Expected a single " + kind + " module");
  const attrs = new Map(matches[0].attrs.map((a) => [a.name, a.value]));
  const fields = {};
  for (const key of Object.keys(schemas[kind].shape)) {
    const raw = attrs.get("data-pm-" + key.replaceAll("_", "-"));
    if (raw === undefined) throw Error("Missing " + key);
    fields[key] = JSON.parse(raw);
  }
  const data = schemas[kind].parse(fields);
  if (kind === "quote") {
    const all = [...data.tiers, ...data.addons];
    if (new Set(all.map((i) => i.sku)).size !== all.length)
      throw Error("Duplicate SKU");
    data.revision = createHash("sha256")
      .update(JSON.stringify(data))
      .digest("hex");
  }
  return data;
}
// No client-supplied URLs, prices or routing IDs. Pull only the canonical published pages.
export function editorPolicy(env, transport = fetch) {
  const cache = new Map();
  return async (kind) => {
    if (!env.SUITE_CMS_ORIGIN) return null;
    const origin = new URL(env.SUITE_CMS_ORIGIN);
    if (origin.protocol !== "https:" || origin.origin !== env.SUITE_CMS_ORIGIN)
      throw failure(503, "Invalid CMS origin");
    const path = kind === "library" ? "/resource-portal" : "/suite-hub";
    let cached = cache.get(path);
    if (!cached || cached.expires <= Date.now()) {
      const html = transport(origin.origin + path, {
        redirect: "error",
        signal: AbortSignal.timeout(7000),
      }).then((r) => {
        if (!r.ok) throw Error("CMS unavailable");
        return r.text();
      });
      cached = { html, expires: Date.now() + 30000, policies: new Map() };
      cache.set(path, cached);
    }
    try {
      if (!cached.policies.has(kind))
        cached.policies.set(kind, parsePolicy(await cached.html, kind));
      return cached.policies.get(kind);
    } catch {
      if (cache.get(path) === cached) cache.delete(path);
      throw failure(503, "Published module configuration unavailable");
    }
  };
}
