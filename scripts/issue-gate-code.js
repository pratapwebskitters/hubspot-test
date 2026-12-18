// Trusted operator tool. Deliver only to the verified owner of the email address.
import { createHmac } from "node:crypto";
import { form, slug } from "../proxy-server/common.js";
import { createInterface } from "node:readline/promises";
try {
  process.loadEnvFile(new URL("../proxy-server/.env", import.meta.url));
  const key = process.env.GATE_SIGNING_SECRET;
  if (!key || key.length < 32) throw Error("Missing GATE_SIGNING_SECRET");
  const asset = slug.parse(process.argv[2]);
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let email;
  try {
    email = form.email.parse(
      await input.question("Verified recipient email: "),
    );
  } finally {
    input.close();
  }
  const expires = Math.floor(Date.now() / 1000) + 900;
  const proof = createHmac("sha256", key)
    .update(JSON.stringify([email, asset, expires]))
    .digest("hex");
  console.log("Access code (valid 15 minutes):", expires + "." + proof);
} catch (err) {
  console.error(
    "Check the asset slug, recipient email and local gate configuration.",
  );
  process.exitCode = 1;
}
