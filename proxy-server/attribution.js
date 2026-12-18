import { z } from "zod";
import { failure } from "../src/app/functions/lib/hubspot-client.js";

const tags = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "referrer",
];
const schema = z.strictObject(
  Object.fromEntries(
    tags.map((k) => [
      k,
      z
        .string()
        .max(k === "referrer" ? 512 : 120)
        .optional(),
    ]),
  ),
);
export function attribution(header) {
  if (!header) return {};
  try {
    const parsed = schema.parse(JSON.parse(decodeURIComponent(header)));
    const fields = {};
    for (const k of tags) {
      let v = parsed[k]?.replace(/[\x00-\x1f\x7f]/g, " ").trim();
      if (!v) continue;
      if (k === "referrer") {
        const u = new URL(v);
        if (!["http:", "https:"].includes(u.protocol)) continue;
        v = (u.origin + u.pathname).slice(0, 512);
      }
      fields["suite_" + k] = v;
    }
    return fields;
  } catch {
    throw failure(400, "Invalid attribution");
  }
}
export function noteAttribution(fields = {}) {
  const escape = (s) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return Object.entries(fields)
    .map(([k, v]) => "<br>" + k.slice(6) + ": " + escape(v))
    .join("");
}
