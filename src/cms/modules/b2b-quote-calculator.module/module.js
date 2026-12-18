window.SuiteAPI.mount(
  ".suite-quote",
  async ({ form, button, request, message, submit }) => {
    const { service, quantity } = form.elements;
    const money = (cents) =>
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
      }).format(cents / 100);
    let prices;
    try {
      ({ prices } = await request("quote-catalog"));
      service.replaceChildren(
        ...Object.keys(prices).map(
          (sku) =>
            new Option(
              sku
                .replaceAll("_", " ")
                .replace(/\b\w/g, (c) => c.toUpperCase())
                .replace(/^Crm /, "CRM "),
              sku,
            ),
        ),
      );
    } catch {
      message("Pricing is unavailable. Reload the page to try again.", true);
      return;
    }
    function calculate() {
      form.querySelector("output").textContent = quantity.validity.valid
        ? money(prices[service.value] * quantity.valueAsNumber)
        : "—";
    }
    form.addEventListener("input", calculate);
    calculate();
    button.disabled = false;
    let last, key;
    submit(async (data) => {
      const body = {
        ...data,
        items: [{ sku: service.value, quantity: quantity.valueAsNumber }],
      };
      const fingerprint = JSON.stringify(body);
      if (last !== fingerprint) {
        key = crypto.randomUUID();
        last = fingerprint;
      }
      const result = await request("quote-submit", body, key);
      last = null;
      return (
        "Quote requested. Estimated total " +
        money(Number(result.amount) * 100) +
        "."
      );
    });
  },
);
