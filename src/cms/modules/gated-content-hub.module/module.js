window.SuiteAPI.mount(
  ".suite-library",
  async ({ root, form, button, request, message }) => {
    const cards = root.querySelector(".library-items"),
      result = root.querySelector(".library-result");
    const key = "pmorix.unlocked.v1";
    const seen = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "[]");
      if (Array.isArray(saved))
        saved.filter((x) => typeof x === "string").forEach((x) => seen.add(x));
    } catch {
      /* Storage can be unavailable in private browsing. */
    }
    let fileUrl;
    function clear() {
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      fileUrl = null;
      result.hidden = true;
      result.replaceChildren();
      message("");
    }
    window.addEventListener("pagehide", clear);
    let assets;
    try {
      ({ assets } = await request("gated-assets"));
    } catch {
      cards.textContent =
        "The library is unavailable. Reload this page to try again.";
      return;
    }
    cards.replaceChildren();
    if (!assets.length) {
      cards.textContent = "No resources are available yet.";
      return;
    }
    const badges = new Map();
    for (const asset of assets) {
      const label = document.createElement("label"),
        radio = document.createElement("input");
      radio.type = "radio";
      radio.required = true;
      radio.name = "asset";
      radio.value = asset.asset_slug;
      const category = document.createElement("small"),
        title = document.createElement("strong"),
        summary = document.createElement("span"),
        badge = document.createElement("em");
      category.textContent = asset.category.replaceAll("_", " ");
      title.textContent = asset.title;
      summary.textContent = asset.summary;
      badge.textContent = seen.has(asset.asset_slug)
        ? "Previously unlocked"
        : "Access code required";
      badges.set(asset.asset_slug, badge);
      label.append(radio, category, title, summary, badge);
      cards.append(label);
    }
    form.addEventListener("input", () => {
      clear();
      button.disabled =
        !cards.querySelector(":checked") || form.hasAttribute("aria-busy");
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (button.disabled) return;
      clear();
      const { email, website, asset, code } = Object.fromEntries(
        new FormData(form),
      );
      const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(code.trim());
      if (!match) {
        message("Paste the complete code from your invitation.", true);
        return;
      }
      const chosen = assets.find((a) => a.asset_slug === asset);
      form.setAttribute("aria-busy", "true");
      button.disabled = true;
      message("Checking your access…");
      try {
        const { url, sample } = await request("gate-unlock", {
          email,
          website,
          asset,
          expires: Number(match[1]),
          proof: match[2],
        });
        if (
          form.elements.email.value !== email ||
          form.elements.code.value !== code ||
          form.elements.asset.value !== asset
        )
          return;
        const a = document.createElement("a");
        if (typeof sample === "string") {
          fileUrl = URL.createObjectURL(
            new Blob([sample], { type: "text/plain;charset=utf-8" }),
          );
          a.href = fileUrl;
          a.download = asset + ".txt";
          a.textContent = "Download " + chosen.title + " (.txt)";
        } else {
          const link = new URL(url);
          if (link.protocol !== "https:" || link.username || link.password)
            throw Error("Invalid link");
          a.href = link.href;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = "Open " + chosen.title + " ↗";
        }
        result.replaceChildren(a);
        result.hidden = false;
        seen.add(asset);
        try {
          localStorage.setItem(key, JSON.stringify([...seen]));
        } catch {
          /* The verified link still works. */
        }
        badges.get(asset).textContent = "Previously unlocked";
        form.elements.code.value = "";
        message("Access verified. Your resource is ready.");
      } catch (err) {
        message(
          err.status === 403
            ? "Check the email, selected resource and code, or request a new invitation."
            : "Access could not be confirmed. Please try again.",
          true,
        );
      } finally {
        form.removeAttribute("aria-busy");
        button.disabled = false;
      }
    });
  },
);
