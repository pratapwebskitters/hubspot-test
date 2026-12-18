export const crm = "/crm/v3/objects";
export const failure = (status, message) =>
  Object.assign(new Error(message), { status });

export function serial() {
  let tail = Promise.resolve();
  return (fn) => {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };
}

export function client(
  token = process.env.PRIVATE_APP_ACCESS_TOKEN,
  transport = fetch,
) {
  async function request(path, method = "GET", body) {
    if (!token) throw failure(503, "Private app token missing");
    for (let attempt = 0; ; attempt++) {
      const response = await transport("https://api.hubapi.com" + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (
        attempt < 2 &&
        (response.status === 429 ||
          (method === "GET" && response.status >= 500))
      ) {
        const seconds =
          Number(response.headers.get("retry-after")) || 2 ** attempt;
        if (seconds <= 10) {
          await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
          continue;
        }
      }
      if (!response.ok)
        throw failure(response.status, "HubSpot HTTP " + response.status);
      return response.status === 204 ? null : response.json();
    }
  }
  async function contact(email) {
    const { results } = await request(crm + "/contacts/search", "POST", {
      filterGroups: [
        { filters: [{ propertyName: "email", operator: "EQ", value: email }] },
      ],
      properties: [
        "email",
        "lifecyclestage",
        "firstname",
        "suite_registered_events",
        "suite_unlocked_assets",
      ],
      limit: 1,
    });
    return results[0];
  }
  async function upsert(email, patch) {
    email = email.trim().toLowerCase();
    const save = async (existing) => {
      const properties =
        typeof patch === "function"
          ? patch(existing?.properties || {}, Boolean(existing))
          : patch;
      return existing
        ? request(crm + "/contacts/" + existing.id, "PATCH", { properties })
        : request(crm + "/contacts", "POST", {
            properties: { ...properties, email },
          });
    };
    const existing = await contact(email);
    try {
      return await save(existing);
    } catch (error) {
      if (existing || error.status !== 409) throw error;
      // Search can lag behind a successful create.
      return save(
        await request(
          crm +
            "/contacts/" +
            encodeURIComponent(email) +
            "?idProperty=email&properties=email,lifecyclestage,firstname,suite_registered_events,suite_unlocked_assets",
        ),
      );
    }
  }
  function associated(type, properties, id, associationTypeId) {
    return request(crm + "/" + type, "POST", {
      properties,
      associations: [
        {
          to: { id: String(id) },
          types: [
            { associationCategory: "HUBSPOT_DEFINED", associationTypeId },
          ],
        },
      ],
    });
  }
  return {
    request,
    contact,
    upsert,
    associated,
    createDeal: (properties, contactId) =>
      associated("deals", properties, contactId, 3),
  };
}
