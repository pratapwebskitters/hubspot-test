"use strict";
const $ = (s) => document.querySelector(s);
const configs = {
  events: [
    "Events",
    "event",
    "event_title",
    "seats_booked",
    [
      ["event_title", "Event title"],
      ["event_slug", "Event slug", "slug"],
      ["event_date", "Start (local time)", "datetime-local"],
      ["location_or_url", "Location or link"],
      ["status", "Status", ["open", "waitlist", "closed"]],
      ["max_capacity", "Capacity", "number", 20],
      ["seats_booked", "Seats booked", "number", 0],
    ],
  ],
  "booking-slots": [
    "Booking slots",
    "slot",
    "service_name",
    "current_bookings",
    [
      ["service_name", "Service"],
      ["slot_code", "Slot code", "slug"],
      ["slot_start", "Start (local time)", "datetime-local"],
      ["duration_mins", "Minutes", "number", 30],
      ["owner_email", "Owner email (optional)", "email"],
      ["is_active", "Availability", ["Active", "Inactive"]],
      ["max_bookings", "Capacity", "number", 1],
      ["current_bookings", "Bookings", "number", 0],
    ],
  ],
  "gated-assets": [
    "Gated assets",
    "asset",
    "title",
    null,
    [
      ["title", "Title"],
      ["asset_slug", "Asset slug", "slug"],
      ["summary", "Summary", "textarea"],
      ["resource_url", "Private HTTPS link", "url"],
      ["category", "Category", ["whitepaper", "course_preview", "case_study"]],
      [
        "required_stage",
        "Minimum lifecycle stage",
        [
          "subscriber",
          "lead",
          "marketingqualifiedlead",
          "salesqualifiedlead",
          "opportunity",
          "customer",
          "evangelist",
        ],
      ],
    ],
  ],
};
let key = sessionStorage.getItem("ADMIN_API_KEY"),
  tab = "events",
  rows = [],
  editing,
  sequence = 0;
const dialog = $("dialog");
function logout() {
  sequence++;
  sessionStorage.removeItem("ADMIN_API_KEY");
  key = null;
  rows = [];
  editing = null;
  dialog.close();
  $("#fields").replaceChildren();
  $("#list").replaceChildren();
  $("#login").hidden = false;
  $("#panel").hidden = $("#logout").hidden = true;
  $("#key").value = $("#error").textContent = $("#search").value = "";
  $("#key").focus();
}
async function api(method = "GET", row, data) {
  const res = await fetch("/api/admin/" + tab + (row ? "/" + row.id : ""), {
    method,
    redirect: "error",
    headers: {
      "x-admin-key": key,
      "Content-Type": "application/json",
      ...(row ? { "If-Match": '"' + row.revision + '"' } : {}),
    },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (res.status === 401) logout();
  if (!res.ok) throw Error(result.error || "Request failed");
  return result;
}
function node(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function action(label, run) {
  const b = node("button", label);
  b.onclick = run;
  return b;
}
function render() {
  const [, , title, count] = configs[tab];
  const list = $("#list");
  list.replaceChildren();
  const term = $("#search").value.toLowerCase().trim();
  for (const row of rows) {
    const meta = count
      ? new Date(row.event_date ?? row.slot_start).toLocaleString() +
        " · " +
        (row.location_or_url ?? row.duration_mins + " min") +
        " · " +
        (row.status ?? (row.is_active ? "Active" : "Inactive"))
      : row.category.replaceAll("_", " ") + " · " + row.asset_slug;
    if (
      !(row[title] + " " + meta + " " + (row.event_slug ?? row.slot_code ?? ""))
        .toLowerCase()
        .includes(term)
    )
      continue;
    const card = node("article", ""),
      info = node("div", ""),
      tools = node("footer", "");
    info.append(node("strong", row[title]), meta);
    card.append(
      info,
      node(
        "span",
        count
          ? row[count] +
              " / " +
              (row.max_capacity ?? row.max_bookings) +
              " booked"
          : row.required_stage,
      ),
    );
    tools.append(action("Edit", () => edit(row)));
    if (count) tools.append(action("Reset", () => change(row, false)));
    const del = action("Delete", () => change(row, true));
    del.className = "danger";
    tools.append(del);
    card.append(tools);
    list.append(card);
  }
  $("#status").textContent =
    list.childElementCount +
    " of " +
    rows.length +
    " records" +
    (count
      ? " · Times shown in " + Intl.DateTimeFormat().resolvedOptions().timeZone
      : "");
}
async function load() {
  const id = ++sequence;
  $("#list").replaceChildren();
  $("#status").textContent = "Loading…";
  $("#add").disabled = true;
  try {
    const result = await api();
    if (sequence !== id) return;
    rows = result;
    sessionStorage.setItem("ADMIN_API_KEY", key);
    $("#login").hidden = true;
    $("#key").value = "";
    $("#panel").hidden = $("#logout").hidden = false;
    $("#heading").textContent = configs[tab][0];
    $("#add").textContent = "+ Add " + configs[tab][1];
    $("#add").disabled = false;
    for (const button of $("nav").children)
      button.setAttribute("aria-pressed", button.dataset.tab === tab);
    render();
  } catch (e) {
    if (!$("#login").hidden) $("#error").textContent = e.message;
    else $("#status").textContent = e.message;
  }
}
async function change(row, remove) {
  const [, , title, count] = configs[tab];
  if (
    !confirm(
      (remove ? "Delete " : "Reset bookings to zero for ") +
        row[title] +
        "? This does not cancel CRM records or clear registration history.",
    )
  )
    return;
  try {
    await api(
      remove ? "DELETE" : "PUT",
      row,
      remove ? undefined : { [count]: 0 },
    );
    await load();
  } catch (e) {
    $("#status").textContent = e.message;
  }
}
function edit(row) {
  editing = row;
  const [, name, , count, fields] = configs[tab];
  $("h2").textContent = (row ? "Edit " : "Add ") + name;
  $("#fields").replaceChildren();
  $("#warning").textContent = "";
  $("#hint").textContent = !count
    ? "Use a unique slug. Reusing one can give existing invitations access to a different file."
    : tab === "events"
      ? "Changing counts does not change CRM registrations."
      : "Choose a capacity above one for groups. Other calendar commitments block overlapping times.";
  for (const [field, label, type = "text", initial = ""] of fields) {
    const wrap = node("label", label);
    const el = document.createElement(
      Array.isArray(type)
        ? "select"
        : type === "textarea"
          ? "textarea"
          : "input",
    );
    el.name = field;
    el.required = type !== "email";
    if (Array.isArray(type))
      type.forEach((s, i) =>
        el.add(
          new Option(
            s.replaceAll("_", " "),
            field === "is_active" ? String(1 - i) : s,
          ),
        ),
      );
    else if (type === "slug") {
      el.pattern = "[A-Za-z0-9_\\-]{1,80}";
      el.placeholder = "e.g. sales-workshop";
    } else if (type !== "textarea") el.type = type;
    if (type === "number") el.min = field === count ? 0 : 1;
    if (["url", "textarea", "datetime-local", "email"].includes(type))
      wrap.className = "wide";
    let value = row?.[field] ?? initial;
    if (type === "datetime-local") {
      el.step = "0.001";
      if (value)
        value = new Date(value - new Date(value).getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, -1);
    }
    if (value !== "") el.value = value;
    wrap.append(el);
    $("#fields").append(wrap);
  }
  dialog.showModal();
}
$("#editor").onsubmit = async (e) => {
  e.preventDefault();
  const data = {};
  for (const el of $("#fields").querySelectorAll("input,textarea,select")) {
    data[el.name] =
      el.type === "datetime-local"
        ? new Date(el.value).getTime()
        : el.type === "number" || el.name === "is_active"
          ? Number(el.value)
          : el.value.trim();
  }
  $("#save").disabled = true;
  try {
    await api(editing ? "PUT" : "POST", editing, data);
    dialog.close();
    await load();
  } catch (err) {
    $("#warning").textContent = err.message;
  } finally {
    $("#save").disabled = false;
  }
};
for (const name of Object.keys(configs)) {
  const b = action(configs[name][0], () => {
    tab = name;
    rows = [];
    $("#search").value = "";
    load();
  });
  b.dataset.tab = name;
  $("nav").append(b);
}
$("#login").onsubmit = (e) => {
  e.preventDefault();
  key = $("#key").value.trim();
  load();
};
$("#refresh").onclick = load;
$("#search").oninput = render;
$("#add").onclick = () => edit(null);
$("#cancel").onclick = () => dialog.close();
$("#logout").onclick = logout;
if (key) load();
