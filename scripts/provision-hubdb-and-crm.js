import { fileURLToPath } from "node:url";
import { client } from "../src/app/functions/lib/hubspot-client.js";

const groupName = "cms_suite_activity";
const properties = "/crm/v3/properties/contacts";
const fields = [
  ...[
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "referrer",
  ].map((k) => [k, "Session " + k.replace("utm_", "UTM "), "string", "text"]),
  ["last_interaction_type", "Last interaction type", "enumeration", "select"],
  ["quote_estimate", "Quote estimate", "number", "number"],
  ["quote_summary", "Quote summary", "string", "textarea"],
  ["registered_events", "Registered events", "string", "textarea"],
  ["next_booking_datetime", "Next booking time", "datetime", "date"],
  ["booking_service", "Booking service", "string", "text"],
  ["unlocked_assets", "Unlocked assets", "string", "textarea"],
].map(([suffix, label, type, fieldType]) => ({
  name: "suite_" + suffix,
  label,
  type,
  fieldType,
  groupName,
  ...(type === "enumeration" && {
    options: ["quote", "event", "booking", "gated_content"].map(
      (value, displayOrder) => ({
        value,
        label: value.replace("_", " "),
        displayOrder,
      }),
    ),
  }),
}));

export async function provision(request, dry = false, log = console.log) {
  const specs = [
    [
      properties + "/groups",
      { name: groupName, label: "CMS Suite Activity", displayOrder: 1 },
    ],
    ...fields.map((body) => [properties, body]),
  ];
  for (const [base, body] of specs) {
    const name = body.name;
    const path = base + "/" + name;
    if (dry) {
      log("Would ensure " + name);
      continue;
    }
    let actual;
    try {
      actual = await request(path);
    } catch (e) {
      if (e.status !== 404) throw new Error(name + ": " + e.message);
      try {
        actual = await request(base, "POST", body);
      } catch (err) {
        if (err.status !== 409) throw new Error(name + ": " + err.message);
        actual = await request(path);
      }
    }
    const match = (a, b) =>
      a &&
      a.type === b.type &&
      (!b.options ||
        b.options.every((o) =>
          a.options?.some((x) => (x.value ?? x.name) === (o.value ?? o.name)),
        ));
    if (
      body.type &&
      (!match(actual, body) ||
        actual.groupName !== groupName ||
        actual.fieldType !== body.fieldType)
    )
      throw new Error(name + ": incompatible configuration. Review manually.");
    log("Verified " + name);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const flags = process.argv.slice(2);
    if (flags.some((flag) => !["--dry-run", "--crm-only"].includes(flag)))
      throw Error("Expected --dry-run and/or --crm-only");
    const dry = flags.includes("--dry-run");
    if (!dry) {
      try {
        process.loadEnvFile(new URL("../proxy-server/.env", import.meta.url));
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      if (!process.env.PRIVATE_APP_ACCESS_TOKEN)
        throw Error("Set PRIVATE_APP_ACCESS_TOKEN in proxy-server/.env");
    }
    await provision(client().request, dry);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
