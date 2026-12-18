window.SuiteAPI.mount(
  ".suite-booking",
  ({ root, form, button, request, message, submit, setting }) => {
    const { service, day, party_size } = form.elements;
    const times = root.querySelector(".booking-times");
    const dateLabel = new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const timeLabel = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
    let limit = setting("party-limit", 1000000),
      slots = [],
      pending = false,
      loaded = false;
    function options(select, labels) {
      const old = select.value;
      const unique = [...new Set(labels)];
      select.replaceChildren(
        ...(unique.length ? unique : ["No availability"]).map(
          (label) => new Option(label, label),
        ),
      );
      select.disabled = !unique.length;
      if (unique.includes(old)) select.value = old;
    }
    function updateParty() {
      const slot = slots.find(
        (s) => s.rowId === times.querySelector(":checked")?.value,
      );
      party_size.disabled = !slot;
      party_size.max = Math.min(limit, slot?.remaining ?? 1);
    }
    function render() {
      const previous = times.querySelector(":checked")?.value;
      const focused = times.contains(document.activeElement);
      const available = slots.filter((s) => s.service_name === service.value);
      options(
        day,
        available.map((s) => dateLabel.format(s.start)),
      );
      const visible = available.filter(
        (s) => dateLabel.format(s.start) === day.value,
      );
      times.replaceChildren();
      for (const slot of visible) {
        const label = document.createElement("label"),
          radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "rowId";
        radio.value = slot.rowId;
        radio.required = true;
        radio.checked = previous === slot.rowId;
        const time = document.createElement("time"),
          capacity = document.createElement("small");
        time.dateTime = new Date(slot.start).toISOString();
        time.textContent = timeLabel.format(slot.start);
        capacity.textContent =
          slot.duration_mins +
          " min · " +
          slot.remaining +
          " of " +
          slot.max_bookings +
          " available";
        label.append(radio, time, capacity);
        times.append(label);
        if (focused && radio.checked) radio.focus({ preventScroll: true });
      }
      if (!visible.length)
        times.textContent = "No open times right now. Please check back later.";
      updateParty();
      button.disabled =
        !times.querySelector(":checked") || form.hasAttribute("aria-busy");
    }
    function refreshFilters() {
      message("");
      render();
    }
    service.addEventListener("change", refreshFilters);
    day.addEventListener("change", refreshFilters);
    times.addEventListener("change", () => {
      updateParty();
      button.disabled = form.hasAttribute("aria-busy");
      message("");
    });
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const result = await request("booking-slot");
        const filter = setting("service-filter", "");
        limit = Math.min(
          setting("party-limit", 1000000),
          result.party_limit ?? 1000000,
        );
        slots = result.slots
          .filter((s) => !filter || s.service_name === filter)
          .filter((s) => s.remaining > 0 && s.start > Date.now());
        if (!loaded || JSON.stringify(slots) !== loaded) {
          loaded = JSON.stringify(slots);
          const old = times.querySelector(":checked")?.value;
          options(
            service,
            slots.map((s) => s.service_name),
          );
          render();
          if (
            old &&
            !times.querySelector(":checked") &&
            !form.hasAttribute("aria-busy")
          )
            message(
              "That time is no longer available. Choose another time.",
              true,
            );
        }
      } catch {
        loaded = false;
        times.textContent = "We couldn’t load availability. Retrying shortly.";
        button.disabled = service.disabled = day.disabled = true;
      } finally {
        pending = false;
      }
    }
    submit(
      async (data) => {
        const rowId = times.querySelector(":checked").value;
        const chosen = slots.find((s) => s.rowId === rowId);
        const result = await request("booking-slot", {
          ...data,
          rowId,
          party_size: party_size.valueAsNumber,
        });
        const start = new Date(result.start);
        return {
          ...result,
          text:
            setting("confirmation", "Booked") +
            " " +
            chosen.service_name +
            " for " +
            dateLabel.format(start) +
            " at " +
            timeLabel.format(start) +
            " · Party of " +
            result.party_size +
            ".",
        };
      },
      async () => {
        const input = times.querySelector(":checked");
        if (input) input.checked = false;
        party_size.value = "1";
        updateParty();
        loaded = false;
        button.disabled = true;
        await refresh();
      },
    );
    refresh();
    const timer = setInterval(() => {
      if (!root.isConnected) clearInterval(timer);
      else if (!document.hidden && !form.hasAttribute("aria-busy")) refresh();
    }, 30000);
  },
);
