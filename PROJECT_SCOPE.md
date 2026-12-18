# Project Scope: All-in-One HubSpot CMS + CRM Suite

## 1. Objective
Build a unified HubSpot CMS + CRM project supporting four customer journeys in one shared architecture:
1. **B2B Service Quote Calculator:** Interactive pricing estimator that upserts a Contact and creates an associated Deal with calculated line items/amount.
2. **Event Registration:** Webinar/in-person event signup with capacity validation, UTM attribution, and Contact/Event status tracking.
3. **Course / Clinic Booking:** Date/slot & service selector that checks availability, books an appointment, and logs a CRM Meeting/Booking record.
4. **Gated Content Portal:** Progressive-profiling gate + HubL CRM-authenticated/personalized resource hub that unlocks whitepapers/videos based on Contact lifecycle stage.

## 2. HubSpot Tier Compatibility Strategy
- **Active Phase 2 target — free or developer test account:** Run one local Express process at `http://localhost:3000/api`. Use `proxy-server/.env` for credentials. Use SQLite for inventory and the HubSpot API for CRM.
- **Future Worker deployment:** Reuse the Fetch-based client and handlers. Replace the local HTTP adapter and SQLite journal with a Worker and a Durable Object coordinating each inventory table. Keep tokens in Worker secrets.
- **Option A — Content Hub / CMS Enterprise:** Use native HubSpot Serverless Functions (`/_hcms/api/*`) inside `src/app/functions/` for all read/write CRM operations.
- **Option B — Content Hub / CMS Pro:** Keep identical CMS modules and frontend JS contracts (`API_BASE_URL` configurable in `theme.json`), pointing requests to an external lightweight Node/Cloudflare Worker proxy using a HubSpot Private App token.
- **Shared Rule:** Never expose Private App tokens in client-side JS or HubL templates.

## 3. Unified Project Structure
```text
hubspot-all-in-one-suite/
├── AGENTS.md                           # Codex guardrails & HubSpotDev MCP rules
├── PROJECT_SCOPE.md                    # This specification
├── hsproject.json                      # Root HubSpot developer project config
├── scripts/provision-hubdb-and-crm.js  # Idempotent setup
├── proxy-server/                       # Express adapter, CORS, SQLite replay journal
│   ├── db/sqlite-store.js              # Inventory, sample data and capacity transactions
│   ├── server.js
│   ├── quote-submit.js                 # POST /api/quote-submit
│   ├── event-register.js               # POST /api/event-register
│   ├── booking-slot.js                 # GET and POST /api/booking-slot
│   └── gate-unlock.js                  # POST /api/gate-unlock
└── src/
    ├── app/
    │   ├── app-hsmeta.json
    │   ├── functions/lib/hubspot-client.js  # Shared library only
    │   └── extensions/                 # CRM Record UI Extension (Sales/Ops View)
    │       └── customer-journey-card.jsx
    └── cms/                            # CMS Theme, Templates & Modules
        ├── theme.json                  # Theme metadata and API default
        ├── fields.json                 # Editable theme.api_base_url
        ├── css/
        │   └── suite-base.css
        ├── js/
        │   └── suite-api.js            # Shared fetch wrapper, loading states & UTM capture
        ├── templates/
        │   ├── base.html
        │   ├── landing-suite.html      # Modular landing page (Quote + Event + Booking)
        │   └── gated-portal.html       # Resource library + progressive gate template
        └── modules/
            ├── b2b-quote-calculator.module/
            │   ├── module.html
            │   ├── module.css
            │   ├── module.js
            │   └── fields.json         # Service tiers, add-ons, Deal pipeline/stage IDs
            ├── event-registration.module/
            │   ├── module.html
            │   ├── module.css
            │   ├── module.js
            │   └── fields.json         # Event ID, max seats, date/time, confirmation copy
            ├── booking-scheduler.module/
            │   ├── module.html
            │   ├── module.css
            │   ├── module.js
            │   └── fields.json         # Service/course options, slot duration, owner ID
            └── gated-content-hub.module/
                ├── module.html         # HubL CRM property checks + fallback gate form
                ├── module.css
                ├── module.js
                └── fields.json         # Repeatable gated assets, required CRM property/stage
```

## 4. CRM Data Model & Mapping Rules

### A. Custom Contact Properties (Group: `cms_suite_activity`)
- `suite_last_interaction_type` (Enumeration: `quote`, `event`, `booking`, `gated_content`)
- `suite_quote_estimate` (Number) & `suite_quote_summary` (Multi-line text)
- `suite_registered_events` (Multi-line text / semicolon-delimited event IDs)
- `suite_next_booking_datetime` (DateTime) & `suite_booking_service` (Single-line text)
- `suite_unlocked_assets` (Multi-line text / asset slugs)

### B. Object Actions per Journey
1. **Quote Calculator (`quote-submit.js`):** Upsert Contact by `email` -> Create Deal in configured pipeline/stage with `amount = calculated_total` -> Associate Deal to Contact -> Log Note with itemized breakdown.
2. **Event Registration (`event-register.js`):** Check remaining seat count (via a SQLite transaction) -> Upsert Contact -> Append Event ID to `suite_registered_events` -> Defer automated confirmation to a future workflow.
3. **Course / Clinic Booking (`booking-slot.js`):**
   - `GET`: Return available slots for selected date/service (checking existing CRM Meetings/Appointments).
   - `POST`: Re-verify slot lock -> Upsert Contact -> Create CRM Meeting/Appointment engagement -> Associate with Contact & assigned Owner.
4. **Gated Content Portal (`gated-content-hub.module` + `gate-unlock.js`):**
   - Check known Contact via HubL `contact` personalization context or signed session cookie.
   - If known & required fields exist, render direct download/video links immediately; otherwise render progressive-profiling form -> `gate-unlock.js` upserts Contact, appends asset slug, and returns unlocked resource URL.

## 5. Required Private App Scopes (`app-hsmeta.json`)
- `crm.objects.contacts.read`, `crm.objects.contacts.write`
- `crm.objects.deals.read`, `crm.objects.deals.write`
- `crm.objects.owners.read`
- `crm.schemas.contacts.read`, `crm.schemas.contacts.write`

## 6. Security, Validation & Codex Guardrails
- **MCP Verification:** Codex MUST query `HubSpotDev` MCP docs/schemas before generating `hsproject.json`, `app-hsmeta.json`, `serverless.json`, or module `fields.json`.
- **Idempotency & Concurrency:** All endpoints must upsert Contacts by `email` (never duplicate) and enforce atomic slot/seat checks on Event and Booking submissions.
- **Bot & Abuse Protection:** Include honeypot fields, strict payload schema validation, and origin/rate checks on all POST endpoints.
- **Validation Gate:** Run `hs project validate` after every milestone; fix all errors before `hs project upload`.

## 7. Phased Codex Execution Plan
- **Phase 1 (Core and local proxy):** Validate private app metadata, theme settings, provisioning, the shared client, and all four Express handlers. Keep native serverless functions disabled. Run offline tests and `hs project validate`. Provision only with a token for the intended account.
- **Phase 2 (Quote and event UI):** Connect calculator and registration modules to the proxy. Use server-side pricing, live SQLite availability and the configured CRM pipeline. Attribution and automated confirmations remain future work.
- **Phase 3 (Booking and gated UI):** Connect scheduler and portal modules. Integrate identity verification and short-lived signed gate proofs, progressive profiling, group scheduling, and production concurrency controls.
- **Phase 4 (Unified CRM UI Card & Final Validation):** Build `customer-journey-card.jsx` showing all 4 journey touchpoints on the Contact/Deal record, run `hs project validate`, and deploy to your test portal.
