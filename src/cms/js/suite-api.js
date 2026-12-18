(() => {
  if (window.SuiteAPI) return;
  function mount(selector, setup) {
    const init = () =>
      document.querySelectorAll(selector).forEach((root) => {
        if (root.dataset.ready) return;
        root.dataset.ready = "true";
        const form = root.querySelector("form"),
          status = root.querySelector("[role=status]"),
          button = form.querySelector("button");
        const message = (text, error = false) => {
          status.textContent = text;
          status.dataset.error = String(error);
        };
        const base = root.dataset.api.replace(/\/+$/, "");
        async function request(path, data, key) {
          const response = await fetch(
            base + "/" + path,
            data
              ? {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    ...(key ? { "Idempotency-Key": key } : {}),
                  },
                  body: JSON.stringify(data),
                }
              : { cache: "no-store" },
          );
          if (!response.ok)
            throw Object.assign(new Error("Request failed"), {
              status: response.status,
            });
          return response.json();
        }
        const submit = (send, refresh) =>
          form.addEventListener("submit", async (e) => {
            e.preventDefault();
            if (button.disabled) return;
            button.disabled = true;
            form.setAttribute("aria-busy", "true");
            const { email, website } = Object.fromEntries(new FormData(form));
            message("Sending…");
            try {
              const text = await send({ email, website });
              message(text);
              form.elements.email.value = "";
            } catch (err) {
              message(
                err.status === 409
                  ? "Availability changed or this request is pending review. Please check before retrying."
                  : err.status === 429
                    ? "Too many requests. Try again in a minute."
                    : "We couldn’t confirm your request. Please try again.",
                true,
              );
            } finally {
              form.removeAttribute("aria-busy");
              if (refresh) await refresh();
              else button.disabled = false;
            }
          });
        setup({ root, form, button, request, message, submit });
      });
    if (document.readyState === "loading")
      document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
  window.SuiteAPI = { mount };
})();
