import { test } from "node:test";
import assert from "node:assert/strict";
import { client } from "../../src/app/functions/lib/hubspot-client.js";

// Explicit opt-in. Never print CRM records, request bodies or credentials.
test(
  "live HubSpot CRM read access and quote configuration",
  { skip: process.env.SUITE_LIVE !== "1" },
  async (t) => {
    const api = client();
    for (const type of ["contacts", "deals", "meetings", "owners"]) {
      await t.test(type, async () => {
        const path =
          type === "owners"
            ? "/crm/v3/owners/?limit=2"
            : "/crm/v3/objects/" + type + "?limit=1&properties=hs_object_id";
        const { results } = await api.request(path);
        assert.ok(Array.isArray(results));
        if (type === "owners" && !process.env.BOOKING_OWNER_EMAIL)
          assert.equal(results.length, 1, "Set BOOKING_OWNER_EMAIL");
      });
    }
    await t.test("configured deal stage", async () => {
      const pipeline = await api.request(
        "/crm/v3/pipelines/deals/" +
          encodeURIComponent(process.env.DEAL_PIPELINE),
      );
      assert.ok(pipeline.stages.some((s) => s.id === process.env.DEAL_STAGE));
    });
    await t.test("suite properties", async () => {
      const { results } = await api.request("/crm/v3/properties/contacts");
      assert.ok(
        results.filter((p) => p.groupName === "cms_suite_activity").length >=
          13,
      );
    });
  },
);
