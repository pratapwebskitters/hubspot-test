window.SuiteAPI.mount(
  ".suite-quote",
  async ({ form, button, request, message, submit }) => {
    const { service, quantity } = form.elements,
      extras = form.querySelector(".suite-extras");
    const money = (cents) =>
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
      }).format(cents / 100);
    let catalog;
    try {
      catalog = await request("quote-catalog");
      const tiers =
        catalog.tiers ??
        Object.keys(catalog.prices).map((sku) => ({
          sku,
          display_name: sku
            .replaceAll("_", " ")
            .replace(/\b\w/g, (c) => c.toUpperCase())
            .replace(/^Crm /, "CRM "),
        }));
      service.replaceChildren(
        ...tiers.map((t) => new Option(t.display_name, t.sku)),
      );
      for (const a of catalog.addons ?? []) {
        const label = document.createElement("label"),
          input = document.createElement("input");
        input.type = "checkbox";
        input.value = a.sku;
        label.append(
          input,
          " " + a.display_name + " (+" + money(a.price_cents) + ")",
        );
        extras.append(label);
        extras.hidden = false;
      }
    } catch {
      message("Pricing is unavailable. Reload the page to try again.", true);
      return;
    }
    function items() {
      return [
        { sku: service.value, quantity: quantity.valueAsNumber },
        ...Array.from(extras.querySelectorAll("input:checked"), (el) => ({
          sku: el.value,
          quantity: 1,
        })),
      ];
    }
    function calculate() {
      form.querySelector("output").textContent = quantity.validity.valid
        ? money(
            items().reduce(
              (sum, i) => sum + catalog.prices[i.sku] * i.quantity,
              0,
            ),
          )
        : "—";
    }
    form.addEventListener("input", calculate);
    calculate();
    button.disabled = false;
    let last, key;
    submit(async (data) => {
      const body = { ...data, items: items(), revision: catalog.revision };
      const fingerprint = JSON.stringify(body);
      if (last !== fingerprint) {
        key = crypto.randomUUID();
        last = fingerprint;
      }
      try {
        const result = await request("quote-submit", body, key);
        last = null;
        return (
          "Quote requested. Estimated total " +
          money(Number(result.amount) * 100) +
          "."
        );
      } catch (e) {
        if (e.status === 409)
          return "Pricing or request status changed. Reload and check your quote before retrying.";
        throw e;
      }
    });
  },
);
