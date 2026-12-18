import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { createRenderer } from "@hubspot/ui-extensions/testing";
import { Journey } from "./node_modules/.journey-tests/Journey.js";

const properties = {
  suite_last_interaction_type: "gated_content",
  suite_registered_events: "12;13",
  suite_quote_estimate: "0",
  suite_next_booking_datetime: "1798192800000",
  suite_booking_service: "CRM audit",
  suite_unlocked_assets: "guide;case-study",
};
test("Contact card renders all four journeys, including a zero quote", () => {
  const r = createRenderer("crm.record.tab");
  r.mocks.useRecordPropertiesCurrent.willCall(() => ({ properties }));
  const view = r.render(createElement(Journey, { objectTypeId: "0-1" }));
  for (const label of [
    "Resource access",
    "USD 0.00",
    "#12, #13",
    "CRM audit",
    "2026-12-25",
    "guide, case-study",
  ])
    assert.ok(view.toString().includes(label), label);
  assert.equal(r.mocks.useRecordAssociationsCurrent.called, false);
});
test("Deal card separates multiple contacts and supports another page", () => {
  const r = createRenderer("crm.record.tab");
  r.mocks.useRecordAssociationsCurrent.willCall(() => ({
    results: [
      { toObjectId: 1, properties: { ...properties, firstname: "Rina" } },
      { toObjectId: 2, properties: { firstname: "Nina" } },
    ],
    pagination: { hasNextPage: true },
  }));
  const view = r.render(createElement(Journey, { objectTypeId: "0-3" }));
  assert.equal(
    r.mocks.useRecordAssociationsCurrent.calls[0][0].toObjectType,
    "0-1",
  );
  assert.equal(r.mocks.useRecordPropertiesCurrent.called, false);
  assert.match(view.toString(), /Rina.*#12.*Nina.*None recorded.*Next/s);
});
test("Deal without contacts offers guidance", () => {
  const r = createRenderer("crm.record.tab");
  r.mocks.useRecordAssociationsCurrent.willCall(() => ({
    results: [],
    pagination: {},
  }));
  assert.match(
    r.render(createElement(Journey, { objectTypeId: "0-3" })).toString(),
    /Associate a contact/,
  );
});
