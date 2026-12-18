window.SuiteAPI.mount(
  ".suite-event",
  ({ root, form, button, request, submit, message, setting }) => {
    const list = root.querySelector(".suite-sessions");
    let selected;
    list.addEventListener("change", (e) => {
      selected = e.target.value;
      message("");
    });
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const { events } = await request("events");
        const slug = setting("event-slug", "");
        const nodes = events
          .filter((e) => !slug || e.event_slug === slug)
          .map((event) => {
            const label = document.createElement("label"),
              radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "rowId";
            radio.value = event.rowId;
            radio.required = true;
            radio.disabled = event.status !== "open" || event.remaining < 1;
            radio.checked = !radio.disabled && selected === radio.value;
            const text = document.createElement("span"),
              details = document.createElement("small"),
              badge = document.createElement("strong");
            text.textContent = event.event_title;
            details.textContent =
              new Date(event.event_date).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
                timeZoneName: "short",
              }) +
              " · " +
              event.location_or_url;
            text.append(details);
            badge.textContent = radio.disabled
              ? event.status === "closed"
                ? "Closed"
                : "Full"
              : event.remaining + " left";
            label.append(radio, text, badge);
            return label;
          });
        const focused = list.contains(document.activeElement)
          ? document.activeElement.value
          : null;
        list.replaceChildren(...nodes);
        if (!nodes.length) list.textContent = "No upcoming sessions.";
        const first = list.querySelector("input:enabled");
        if (first && selected === undefined) {
          first.checked = true;
          selected = first.value;
        } else if (selected && !list.querySelector(":checked")) {
          selected = null;
          if (form.elements.email.value)
            message(
              "Your session is no longer available. Choose another session.",
              true,
            );
        }
        if (focused)
          Array.from(list.querySelectorAll("input"))
            .find((el) => el.value === focused)
            ?.focus({ preventScroll: true });
        button.disabled = !first || form.hasAttribute("aria-busy");
      } catch {
        list.textContent = "Sessions are unavailable. We’ll retry shortly.";
        button.disabled = true;
      } finally {
        pending = false;
      }
    }
    submit(async (data) => {
      const choice = form.querySelector("input:checked");
      const title = choice.closest("label").querySelector("span")
        .firstChild.textContent;
      const result = await request("event-register", {
        ...data,
        rowId: choice.value,
      });
      return {
        ...result,
        text:
          setting("confirmation", "You’re registered for") + " " + title + ".",
      };
    }, refresh);
    refresh();
    const timer = setInterval(() => {
      if (!root.isConnected) clearInterval(timer);
      else if (!document.hidden && !form.hasAttribute("aria-busy")) refresh();
    }, 30000);
  },
);
