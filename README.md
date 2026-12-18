# pmorix HubSpot workspace

Use `src/cms/` for the theme and `src/app/` for private app metadata.
Replace YOUR_ACCOUNT_ID with your HubSpot account ID. Confirm the intended test account before writes. Keep personal access keys in the CLI's user configuration outside this workspace.

## Architecture and release checklist

HubSpot serves the [Suite Hub](https://247346396.hs-sites-na2.com/suite-hub) and [Resource Portal](https://247346396.hs-sites-na2.com/resource-portal). Their four modules use the shared browser client to call Railway. Express validates each operation, reads published module settings and checks SQLite inventory. The proxy writes HubSpot Contacts, Deals, Meetings and Notes using server credentials. Resend delivers verification and calendar messages. The CRM card reads Contact properties directly, including for Contacts associated with a Deal.

1. Use Node 24 and the HubSpot CLI. Run the local setup below. Keep separate credentials for each portal. Install the static app with the scopes in [app metadata](src/app/app-hsmeta.json) and check `hs project app-install-status --account 247346396`. Before provisioning, confirm the private token belongs to that portal.
2. Run `npm --prefix proxy-server run plan`, then `npm --prefix proxy-server run provision`. The script creates missing properties and reports incompatible definitions. Run `npm --prefix proxy-server run test:live` to confirm CRM reads and the default Deal stage.
3. Deploy the API with one persistent Railway volume. Use [the environment example](proxy-server/.env.example). Set independent random secrets for signing, sessions and administration. Only the backend receives these secrets. Use the hosted origin in the CMS theme and allow the exact public page origins on Railway.
4. In GitHub Actions configure the repository variable `HUBSPOT_ACCOUNT_ID` and secret `HUBSPOT_PERSONAL_ACCESS_KEY`. A push to main uploads changed app and theme paths independently. Railway watches backend paths. Run the offline suites and `hs project validate` before pushing. Confirm the HubSpot build and Railway health after deployment.
5. Publish the two pages with the templates in `cms-crm-suite/templates`. Check with `node scripts/activate-portal.js`. The optional `--publish` flag needs Pages write access for missing pages. If the account only permits reads, publish through HubSpot. Check rendered pages after template changes because existing pages can need republishing.
6. Set `SUITE_CMS_ORIGIN=https://247346396.hs-sites-na2.com` in Railway once the updated modules are public. Use the HTTPS origin without a trailing slash. The proxy fetches only the canonical paths above, rejects redirects and caches the published markup for 30 seconds. Confirm `GET /api/quote-catalog` contains a revision and `GET /api/booking-slot` returns a party limit. A missing or invalid policy fails closed. Keep one instance of each policy module on its canonical page. The same configuration applies to other pages using the API. Limit publishing rights to trusted staff.

## Page Editor settings

| Module | Settings and effect |
| --- | --- |
| Quote | Add 1–25 service tiers and up to 25 one-time add-ons. Set a unique ID, display name and integer USD cents for each. Choose a valid Deal pipeline and matching stage ID from HubSpot. Publish changes to activate them. |
| Events | Optionally filter by exact event slug, edit confirmation copy and set calendar duration in minutes. The default is 60 minutes. Date, location and capacity come from the admin dashboard. |
| Booking | Filter by service name and set confirmation copy and the per-party limit. The lower of the limit and live remaining capacity applies. Admin controls service times, duration, owner and capacity. |
| Gated resources | Choose all resources, above subscriber or off independently for company, job title and phone. Email verification, first name and the asset's minimum lifecycle stage remain in force for the session flow. |

Send the current catalog `revision` and an `items` array with exactly one tier first, followed by distinct add-ons of quantity one. For example, `[{"sku":"crm_audit","quantity":2},{"sku":"follow_up","quantity":1}]` totals $775 at the initial rates. The revision detects stale quotes. Prices and Deal routing come from a server fetch of the published configuration. No price, pipeline, stage or page URL supplied by a shopper is trusted. A stale revision returns 409. Check submission status before retrying. With SUITE_CMS_ORIGIN unset, the local compatibility mode uses the environment price map, default pipeline and default profile rules.

## Campaign data and confirmations

The browser captures the first landing in this tab using sessionStorage key `pmorix.firstTouch.v1`. It sends an encoded JSON `X-Suite-Attribution` header on every module request. Empty values are omitted. UTM values are capped at 120 characters and the referrer at 512. Query strings, credentials and fragments are removed from the referrer. Treat these analytics fields as untrusted user input. Avoid personal data in campaign URLs.

Contact updates write supplied values to `suite_utm_source`, `suite_utm_medium`, `suite_utm_campaign`, `suite_utm_term`, `suite_utm_content` and `suite_referrer`. Existing fields survive absent values. Quote Notes, booking Notes and Meeting descriptions include the escaped attribution for that submission.

Registration and booking responses include an importable UTC calendar file in `ics`. The confirmation link downloads it directly from browser memory. The API reports `accepted` when Resend accepts the message, `download-only` if delivery is disabled for this recipient or `failed` if sending fails. The reservation remains valid in all three cases. Journal replays reuse the original response. Use Resend logs to investigate failed delivery. Calendar files are snapshots and do not synchronize later edits or cancellations.

### Enable public email delivery

1. In [Resend Domains](https://resend.com/domains), add a sending domain or subdomain you own. Keep the current owner-only sender until verification succeeds.
2. At your DNS provider create the exact DKIM and SPF records shown by Resend, including its specified MX and TXT entries for the sending subdomain. Preserve existing inbound mail settings. Follow [Resend's domain guide](https://resend.com/docs/dashboard/domains/introduction) and verify the records in the dashboard.
3. Set a sending-only RESEND_API_KEY for the verified domain. Set RESEND_FROM to an address on that domain, remove RESEND_TEST_RECIPIENT and redeploy. Confirm the session profile reports delivery enabled without test mode. Test a verification email and a calendar attachment with a consenting recipient before launch.
4. In test mode the account owner alone receives verification and confirmation emails. Other registrants still get the browser calendar download. The invitation fallback remains available for gated resources.

## Read-only checks

```sh
hs account list
hs cms list @hubspot --account YOUR_ACCOUNT_ID
codex mcp get hubspot-dev
```

Check uploaded templates with `hs cms list cms-crm-suite/templates`.

If the CLI has no account, run `hs account auth --account YOUR_ACCOUNT_ID --name pmorix --default` in Terminal and follow HubSpot's instructions.

The HubSpot connection in chat handles CRM requests. The local hubspot-dev MCP server uses the CLI for developer tasks. Open a fresh Codex session if the server isn't visible after setup.

## Hosted API

Railway builds the root Dockerfile from main. The image runs the isolated tests and excludes local credentials and SQLite files. Attach one volume at /data to the single replica before deploying. The proxy stores inventory and the request journal in /data/requests.sqlite. Never put this database in Git. Back up the volume before schema changes.

Configure PORT=8080, PRIVATE_APP_ACCESS_TOKEN, DEAL_PIPELINE, DEAL_STAGE, JOURNAL_NAMESPACE and ALLOWED_ORIGINS in Railway. Use exact HTTPS origins separated by commas. Use QUOTE_PRICES_CENTS only when running without the published editor policy. Set GATE_SIGNING_SECRET locally and on Railway to the same private random value of at least 32 bytes.

Check [hosted health](https://pmorix-api-production.up.railway.app/api/health). The crmAtStartup flag reports the last boot-time read of the suite Contact property. This is independent of the database health check. Public inventory endpoints return the current published catalog and SQLite availability. Treat all POSTs as real submissions.

## Local setup

Use Node 22.13+ and a recent HubSpot CLI. The active source directories are `src/app` and `src/cms`. From the project root, run the following commands.

```sh
test -f proxy-server/.env || cp proxy-server/.env.example proxy-server/.env
npm --prefix proxy-server ci
npm --prefix proxy-server test
npm --prefix proxy-server run plan
hs project validate
npm --prefix proxy-server start
```

Check [local health](http://localhost:3000/api/health). The configured flag indicates token presence only. On a fresh checkout copy `proxy-server/.env.example` to `proxy-server/.env` if absent. Fill in PRIVATE_APP_ACCESS_TOKEN for the intended account, set ALLOWED_ORIGINS to exact frontend origins, and restart. Use a different JOURNAL_NAMESPACE per account. Never put tokens or signing secrets in HubL or browser code. CLI login and private app credentials are independent.

Inventory lives in `proxy-server/requests.sqlite` alongside the request journal. On first startup, the SQLite store builds three tables from `schemas/hubdb-schemas.json` and seeds each with three examples. Restarting preserves bookings and never reseeds existing tables. Times are UTC milliseconds. Example asset links use example.com. Replace them and sample pricing before taking real submissions.

Run `npm --prefix proxy-server run test:live` for read-only CRM and pipeline checks. Regular tests use simulated API responses and isolated databases. The provisioning script now manages only the Contact property group and thirteen fields. Use `npm --prefix proxy-server run provision` only for an account that needs these definitions.

## CMS theme

The Suite Hub template combines quote and event modules with a booking scheduler. Configure API base URL in the theme editor. All modules require the base layout's suite-api.js and suite-base.css. A HubSpot project validation does not render HubL. Preview the theme separately in a CMS environment before publishing.

## HTTP contract

The theme editor reads `src/cms/fields.json` as `theme.api_base_url`. HubSpot supports a choice selector here. The hosted Railway API is the default. Choose Local development for testing on localhost. Select /api only if a proxy is routed on the same domain. For a separately hosted backend, add its HTTPS API base URL as a choice, deploy, and select it in the theme editor. Hosted pages need an accessible HTTPS proxy and a matching origin. For local tests send JSON with an allowed Origin, email, and an optional empty website honeypot.

- GET /api/events returns upcoming events with remaining counts. The module refreshes every 30 seconds and after submission.
- GET /api/gated-assets lists public card fields only. Private URLs are loaded only after verification.
- GET /api/quote-catalog returns prices in USD cents. An empty catalog uses sample rates of $350 for a CRM audit, $900 for pipeline setup and $250 for training.
- In local compatibility mode POST /api/quote-submit accepts items such as `[{"sku":"basic","quantity":2}]` and an Idempotency-Key header of 8–128 letters, digits, underscores or hyphens. Set QUOTE_PRICES_CENTS to a JSON map such as `{"basic":1050}` and confirm DEAL_PIPELINE and DEAL_STAGE. The server calculates the amount and saves an itemized note.
- POST /api/event-register and /api/booking-slot accept a numeric SQLite rowId as a string. One registration per email and row. Bookings accept an optional positive integer `party_size` (default 1). Group slots accept multiple parties until full.
- GET /api/booking-slot?date=2027-01-15&service=Consultation filters available SQLite slots by UTC day and service. Both filters are optional. POST rechecks CRM calendar conflicts. Set BOOKING_OWNER_EMAIL when more than one owner exists.
- The invitation fallback for POST /api/gate-unlock requires asset, expires (Unix seconds within 15 minutes), and proof. A trusted identity service must first verify email ownership, then sign JSON.stringify([normalizedEmail,asset,expires]) with HMAC-SHA256 and return lowercase hex. Use a random GATE_SIGNING_SECRET of at least 32 characters. A signed invitation can create a new subscriber for subscriber-level access. Higher tiers require an eligible existing Contact. Unknown required stages are denied.

## Concurrency and recovery

Run one local proxy for ordered Contact updates. SQLite uses BEGIN IMMEDIATE and a conditional increment to enforce capacity. Public lists reflect local inventory. The proxy releases the hold on a definite first-write rejection. After an uncertain or partially successful CRM write, it preserves the pending entry and holds capacity to prevent duplicate bookings. SQLite and HubSpot cannot commit together. Reconcile pending requests against Contact and Meeting records before releasing any seat. Keep the database and its WAL together and never reset the journal to retry a request. A future Worker deployment needs a persistent storage adapter.

## Booking and gated resources

Use the Booking and Gated Portal templates or add their modules to a drag-and-drop area. Booking shows visitor-local times, refreshes availability every 30 seconds while visible and records a Contact, Meeting and Note. Each seeded slot is one-to-one. Set capacity above one in /admin to allow groups. The API caches owner calendar windows for 15 seconds, then checks again on submission. Only meetings linked to the same group slot and exact time window can overlap. Group size is recorded in the Meeting and Note.

For manual invitations, first verify the recipient's email ownership. From the repository root run `node scripts/issue-gate-code.js automation-preview` and enter that address. Deliver the resulting code privately to the verified recipient. The code works for that email and resource for 15 minutes. The utility sends no mail. Other seeded slugs are `pipeline-guide` (lead) and `retention-study` (customer).

The three placeholder links serve demo text files after verification. Replace the SQLite resource URLs with HTTPS links for real content. The portal stores only opened slugs in localStorage. Verified sessions refresh their CRM access after reload. Use expiring URLs or authenticated file hosting if copied links must also be protected.

## CRM journey card

Add **CMS customer journey** to the middle column of the desired Contact and Deal record layouts in HubSpot. On Deals the card lists associated Contacts five at a time. Booking timestamps on the card use UTC.

HubSpot requires the package in `src/app/cards`. The `src/app/extensions` symlink points there. Run `npm ci --prefix src/app/cards` and `npm test --prefix src/app/cards` to type-check and test the card. Run `npm test --prefix proxy-server` for isolated API and SQLite tests and `npm --prefix proxy-server run test:live` for read-only HubSpot checks.

## Inventory administration

Open [the Railway dashboard](https://pmorix-api-production.up.railway.app/admin) or [local admin](http://localhost:3000/admin). The sign-in screen is public. Inventory and every change require the separate `ADMIN_API_KEY`. The dashboard stores it in this tab's sessionStorage. Use **Sign out** when finished. Only share this key with trusted administrators who may view private resource links and change or delete records.

Set a unique random 32-byte key (64 hex characters) in `proxy-server/.env` and in Railway → pmorix-api → Variables → ADMIN_API_KEY. For a new installation generate it with a password manager. Restart the proxy and deploy the variable changes. Missing or short keys disable admin access. Never put this key in HubSpot, GitHub, URLs or client source. Rotate it in both locations if disclosed. On macOS, copy the existing local key from the repository root without printing it:

```sh
node --env-file=proxy-server/.env -e 'process.stdout.write(process.env.ADMIN_API_KEY)' | pbcopy
```

Dates use your browser's local time and are stored as UTC milliseconds. Reset changes only the SQLite count. It does not cancel HubSpot meetings, clear existing registrations, or permit duplicate submissions. Check pending CRM writes before reducing a count. For a new occurrence create a new record. Deleting a row removes it from inventory while retaining CRM history. Use a fresh asset slug for different content because signed codes identify assets by slug.

### API

Send `x-admin-key` with every request and use JSON for writes. The three collections are `/api/admin/events`, `/api/admin/booking-slots` and `/api/admin/gated-assets`. GET lists all rows, including inactive or past items. POST creates a row using the column names in [the inventory schema](schemas/hubdb-schemas.json). Use GET, PUT (changed fields only) or DELETE with `/<id>` appended. PUT and DELETE also accept an ID in the JSON body or query string on the collection route. Send the latest row's revision in a quoted `If-Match` header to reject stale edits with HTTP 409. The dashboard does this automatically. For example, PUT `{"seats_booked":0}` to an event or `{"current_bookings":0}` to a slot to reset it.

## Phase 5 visitor access

Configure `SESSION_SECRET` (32 random bytes or more), `RESEND_API_KEY` (sending only) and `RESEND_FROM` (a sender on a verified domain) in the Railway service. Keep them server-side. Without the Resend pair the portal offers the signed invitation fallback. The email flow uses POST /api/session/start and /api/session/verify with a six-digit code. Codes expire after ten minutes, allow five guesses and are consumed once. Codes are never returned to the browser or stored in plaintext.

A successful public form remembers the visitor's own submitted email for one day. It never authorizes reading another person's Contact. After verifying email, the visitor has a seven-day signed, Secure, partitioned HttpOnly cookie bound to the Contact ID and email. GET /api/session/profile rechecks the Contact, and POST /api/session/logout revokes the session. Use credentialed fetch from an allowlisted origin. Browsers that block cross-site cookies may require a same-site proxy.

The portal requests first name and email initially, then asks only for missing company, job title and phone for tiers above subscriber. The server checks lifecycle eligibility before releasing a resource and never promotes an existing Contact to unlock it. Selecting an eligible resource with complete details opens access immediately. Codes are sent only when requested through the verification form. To test locally, use the environment example and a localhost origin in ALLOWED_ORIGINS.

For owner-only testing, set RESEND_FROM to `onboarding@resend.dev` and RESEND_TEST_RECIPIENT to the account owner's address in Railway. The API rejects other email recipients before sending. In test mode the portal also supports signed invitations. To enable public delivery, configure RESEND_FROM on a domain verified by Resend and remove RESEND_TEST_RECIPIENT.
