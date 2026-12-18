(() => {
  if (window.SuiteAPI) return;
  function firstTouch() {
    const key = "pmorix.firstTouch.v1";
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) return JSON.parse(saved);
    } catch {}
    const params = new URLSearchParams(location.search),
      data = {};
    for (const name of [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
    ]) {
      const value = params.get(name)?.trim();
      if (value) data[name] = value.slice(0, 120);
    }
    try {
      const ref = new URL(document.referrer);
      if (["http:", "https:"].includes(ref.protocol))
        data.referrer = (ref.origin + ref.pathname).slice(0, 512);
    } catch {}
    try {
      sessionStorage.setItem(key, JSON.stringify(data));
    } catch {}
    return data;
  }
  const campaign = {
    "X-Suite-Attribution": encodeURIComponent(JSON.stringify(firstTouch())),
  };
  const profiles = new Map();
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
                  credentials: "include",
                  headers: {
                    ...campaign,
                    "Content-Type": "application/json",
                    ...(key ? { "Idempotency-Key": key } : {}),
                  },
                  body: JSON.stringify(data),
                }
              : {
                  headers: campaign,
                  cache: "no-store",
                  credentials: "include",
                },
          );
          if (!response.ok)
            throw Object.assign(new Error("Request failed"), {
              status: response.status,
            });
          return response.json();
        }
        if (!profiles.has(base))
          profiles.set(
            base,
            request("session/profile").catch(() => ({ verified: false })),
          );
        const profile = profiles.get(base);
        function welcome(p) {
          if (p.email && !form.elements.email.value)
            form.elements.email.value = p.email;
          if (!p.email || document.querySelector(".suite-welcome")) return;
          const box = document.createElement("div"),
            signout = document.createElement("button");
          box.className = "suite-welcome";
          box.append(
            p.verified
              ? ["Welcome back", p.firstname, p.company ? "· " + p.company : ""]
                  .filter(Boolean)
                  .join(" ")
              : "Remembered on this device",
          );
          signout.type = "button";
          signout.textContent = p.verified ? "Sign out" : "Forget email";
          signout.onclick = async () => {
            try {
              await request("session/logout", {});
              location.reload();
            } catch {
              message("Sign-out failed. Try again.", true);
            }
          };
          box.append(signout);
          (document.querySelector(".suite-intro") || root).append(box);
        }
        profile.then(welcome);
        let file;
        function release() {
          if (file) URL.revokeObjectURL(file);
          file = null;
        }
        window.addEventListener("pagehide", release);
        function showConfirmation({ text, ics, confirmation }) {
          message(text);
          release();
          if (!ics) return;
          file = URL.createObjectURL(
            new Blob([ics], { type: "text/calendar;charset=utf-8" }),
          );
          const link = document.createElement("a");
          link.href = file;
          link.download = "pmorix.ics";
          link.textContent = "Add to calendar (.ics)";
          status.append(document.createElement("br"), link);
          if (confirmation === "failed")
            status.append(
              " Email delivery failed. Your reservation is confirmed.",
            );
        }
        const setting = (name, fallback) => {
          try {
            return JSON.parse(root.getAttribute("data-pm-" + name)) ?? fallback;
          } catch {
            return fallback;
          }
        };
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
              if (typeof text === "string") message(text);
              else showConfirmation(text);
              form.elements.email.value = email;
              request("session/profile")
                .then((p) => {
                  if (!p.email) return;
                  document.querySelector(".suite-welcome")?.remove();
                  welcome(p);
                  document
                    .querySelectorAll(".suite-card input[name=email]")
                    .forEach((el) => {
                      if (!el.value || el.value === email) el.value = p.email;
                    });
                })
                .catch(() => {});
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
        setup({
          root,
          form,
          button,
          request,
          message,
          submit,
          profile,
          welcome,
          setting,
        });
      });
    if (document.readyState === "loading")
      document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
  window.SuiteAPI = { mount };
})();
