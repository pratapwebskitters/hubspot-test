import { createHash } from "node:crypto";
import { failure } from "../src/app/functions/lib/hubspot-client.js";

function fold(line) {
  let out = "",
    bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > 75) {
      out += "\r\n ";
      bytes = 1;
    }
    out += ch;
    bytes += size;
  }
  return out;
}
const stamp = (ms) =>
  new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
const escape = (s) =>
  String(s)
    .replaceAll("\\", "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/[,;]/g, "\\$&");
export function calendar({
  title,
  start,
  minutes,
  location,
  description,
  uid,
}) {
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Pmorix//CMS Suite//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      "UID:" + uid + "@pmorix",
      "DTSTAMP:" + stamp(Date.now()),
      "DTSTART:" + stamp(start),
      "DTEND:" + stamp(start + minutes * 60000),
      "SUMMARY:" + escape(title),
      ...(location ? ["LOCATION:" + escape(location)] : []),
      "DESCRIPTION:" + escape(description),
      "STATUS:CONFIRMED",
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .map(fold)
      .join("\r\n") + "\r\n"
  );
}
export function canSend(env, email) {
  const test = /@resend\.dev(?:>|$)/i.test(env.RESEND_FROM || "");
  return Boolean(
    env.RESEND_API_KEY &&
    env.RESEND_FROM &&
    (!test || email === env.RESEND_TEST_RECIPIENT?.trim().toLowerCase()),
  );
}
export async function sendMail(env, transport, email, message, key) {
  if (!canSend(env, email)) throw failure(503, "Email unavailable");
  const res = await transport("https://api.resend.com/emails", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: "Bearer " + env.RESEND_API_KEY,
      "Content-Type": "application/json",
      ...(key && { "Idempotency-Key": key }),
    },
    body: JSON.stringify({ from: env.RESEND_FROM, to: [email], ...message }),
  });
  if (!res.ok) throw failure(503, "Email unavailable");
}
export async function confirm(env, transport, email, kind, event) {
  const uid = createHash("sha256")
    .update(JSON.stringify([kind, event.id, event.start]))
    .digest("hex");
  const ics = calendar({ ...event, uid });
  if (!canSend(env, email)) return { ics, confirmation: "download-only" };
  try {
    const key = createHash("sha256")
      .update(uid + email)
      .digest("hex");
    await sendMail(
      env,
      transport,
      email,
      {
        subject: "Pmorix " + kind + " confirmation",
        text: [
          event.title,
          new Date(event.start).toUTCString(),
          event.location,
          event.description,
          "The attached calendar file uses your local time when imported.",
        ]
          .filter(Boolean)
          .join("\n"),
        attachments: [
          {
            filename: kind + ".ics",
            content: Buffer.from(ics).toString("base64"),
            content_type: "text/calendar; charset=utf-8; method=PUBLISH",
          },
        ],
      },
      key,
    );
    return { ics, confirmation: "accepted" };
  } catch {
    // A mail outage must not undo a committed reservation or create another meeting.
    return { ics, confirmation: "failed" };
  }
}
