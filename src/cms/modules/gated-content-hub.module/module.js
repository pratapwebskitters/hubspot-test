window.SuiteAPI.mount(
  ".suite-library",
  async ({ root, form, button, request, message, profile, welcome }) => {
    const cards = root.querySelector(".library-items"),
      result = root.querySelector(".library-result"),
      help = root.querySelector(".library-help"),
      back = root.querySelector(".library-back");
    const fields = form.elements,
      label = button.textContent.trim();
    const key = "pmorix.unlocked.v1";
    let me,
      assets,
      selected,
      invitation = false,
      checking = false,
      file,
      busy = false;
    function clear() {
      if (file) URL.revokeObjectURL(file);
      file = null;
      result.hidden = true;
      result.replaceChildren();
      message("");
    }
    window.addEventListener("pagehide", clear);
    const access = (slug) => me.access?.find((x) => x.asset === slug);
    const switchMode = document.createElement("button");
    switchMode.type = "button";
    switchMode.className = "library-back";
    switchMode.hidden = true;
    back.after(switchMode);
    switchMode.onclick = () => {
      invitation = !invitation;
      fields.code.value = "";
      clear();
      render();
    };
    function render() {
      switchMode.hidden =
        !me.testMode || me.verified || !me.delivery || checking;
      switchMode.disabled = busy;
      switchMode.textContent = invitation
        ? "Use owner email verification"
        : "Use a signed invitation instead";
      root.querySelector(".library-access").hidden = false;
      const info = access(selected);
      const names = me.verified
        ? info?.missing || []
        : invitation || !me.delivery
          ? ["email", "code"]
          : checking
            ? ["code"]
            : ["email", "firstname"];
      for (const name of [
        "email",
        "firstname",
        "company",
        "jobtitle",
        "phone",
        "code",
      ]) {
        const el = fields[name];
        el.required = names.includes(name);
        el.disabled = !el.required || busy;
        el.parentElement.hidden = !el.required;
      }
      for (const radio of cards.querySelectorAll("input")) {
        const a = access(radio.value);
        radio.disabled = busy || (me.verified && !a?.eligible);
        radio.parentElement.querySelector("em").textContent = !me.verified
          ? "Verify to access"
          : !a?.eligible
            ? "Restricted"
            : a.missing.length
              ? "Complete your profile"
              : "Ready to open";
      }
      back.hidden = !checking;
      back.disabled = busy;
      button.disabled = busy || !selected || (me.verified && !info?.eligible);
      button.textContent =
        me.verified || invitation || !me.delivery
          ? label
          : checking
            ? "Verify email"
            : "Email me a code";
      help.textContent = me.verified
        ? !selected
          ? "Choose an available resource."
          : names.length
            ? "Complete the missing details to open this resource."
            : "Your access is verified."
        : invitation || !me.delivery
          ? "Enter the email and code from your signed invitation."
          : checking
            ? "Enter the six-digit code sent to " +
              fields.email.value +
              ". It expires in 10 minutes."
            : me.testMode
              ? "Test mode. Only the account owner can receive a verification email. Other visitors can use a signed invitation."
              : "We’ll send a one-time verification code to your email.";
    }
    function reveal({ sample, url }, asset) {
      const a = document.createElement("a");
      if (typeof sample === "string") {
        file = URL.createObjectURL(
          new Blob([sample], { type: "text/plain;charset=utf-8" }),
        );
        a.href = file;
        a.download = asset + ".txt";
        a.textContent =
          "Download " + assets.find((x) => x.asset_slug === asset).title;
      } else {
        const link = new URL(url);
        if (link.protocol !== "https:" || link.username || link.password)
          throw Error();
        a.href = link.href;
        a.rel = "noopener noreferrer";
        a.target = "_blank";
        a.textContent =
          "Open " + assets.find((x) => x.asset_slug === asset).title + " ↗";
      }
      result.replaceChildren(a);
      result.hidden = false;
      try {
        const saved = JSON.parse(localStorage.getItem(key) || "[]");
        localStorage.setItem(
          key,
          JSON.stringify([...new Set([...saved, asset])]),
        );
      } catch {}
    }
    async function run(automatic = false) {
      if (busy || !selected) return;
      clear();
      const data = Object.fromEntries(new FormData(form));
      busy = true;
      render();
      try {
        if (!me.verified && me.delivery && !invitation) {
          const email = fields.email.value,
            firstname = fields.firstname.value,
            website = data.website;
          if (!checking) {
            await request("session/start", { email, website });
            checking = true;
            return;
          }
          me = await request("session/verify", {
            email,
            firstname,
            website,
            code: data.code.trim(),
          });
          checking = false;
          fields.code.value = "";
          document.querySelector(".suite-welcome")?.remove();
          welcome(me);
          if (!access(selected)?.eligible) {
            selected = null;
            cards.querySelector(":checked").checked = false;
            message(
              "This resource requires a different membership level.",
              true,
            );
            return;
          }
          if (access(selected).missing.length) return;
        }
        const payload = {
          asset: selected,
          email: me.email || data.email,
          website: data.website,
        };
        if (!me.verified) {
          const m = /^(\d{10})\.([a-f0-9]{64})$/.exec(data.code.trim());
          if (!m) {
            message("Enter your complete invitation code.", true);
            return;
          }
          Object.assign(payload, {
            email: data.email,
            expires: Number(m[1]),
            proof: m[2],
          });
        } else {
          for (const k of access(selected).missing) payload[k] = data[k];
        }
        const granted = await request("gate-unlock", payload);
        if (granted.missing) {
          access(selected).missing = granted.missing;
          return;
        }
        fields.code.value = "";
        reveal(granted, selected);
        if (me.verified && !automatic) {
          const refreshed = await request("session/profile");
          if (refreshed.verified) {
            me = refreshed;
            document.querySelector(".suite-welcome")?.remove();
            welcome(me);
          }
        }
      } catch (e) {
        message(
          e.status === 429
            ? "Please wait before requesting another code."
            : e.status === 403
              ? "Access denied. Check your code or reload to sign in again."
              : e.status === 400
                ? "Check the details entered, including your phone number."
                : "We couldn’t complete that request. Please try again.",
          true,
        );
      } finally {
        busy = false;
        render();
      }
    }
    try {
      [me, { assets }] = await Promise.all([profile, request("gated-assets")]);
    } catch {
      cards.textContent = "Library unavailable. Reload to try again.";
      return;
    }
    cards.replaceChildren();
    if (!assets.length) {
      cards.textContent = "No resources are available yet.";
      return;
    }
    for (const a of assets) {
      const card = document.createElement("label"),
        radio = document.createElement("input");
      radio.type = "radio";
      radio.value = a.asset_slug;
      radio.name = "asset";
      card.append(radio);
      for (const [tag, text] of [
        ["small", a.category.replaceAll("_", " ")],
        ["strong", a.title],
        ["span", a.summary],
        ["em", ""],
      ]) {
        const el = document.createElement(tag);
        el.textContent = text;
        card.append(el);
      }
      cards.append(card);
    }
    cards.onchange = (e) => {
      selected = e.target.value;
      clear();
      render();
      if (me.verified && !access(selected).missing.length) run(true);
    };
    back.onclick = () => {
      checking = false;
      fields.code.value = "";
      clear();
      render();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!button.disabled) run();
    };
    form.oninput = clear;
    render();
  },
);
