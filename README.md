# pmorix HubSpot workspace

Use `src/cms/` for the theme and `src/app/` for private app metadata.
Replace YOUR_ACCOUNT_ID with your HubSpot account ID. Confirm the intended test account before writes. Keep personal access keys in the CLI's user configuration outside this workspace.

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

Configure PORT=8080, PRIVATE_APP_ACCESS_TOKEN, DEAL_PIPELINE, DEAL_STAGE, JOURNAL_NAMESPACE and ALLOWED_ORIGINS in Railway. Use exact HTTPS origins separated by commas. Configure QUOTE_PRICES_CENTS before collecting real quotes. Set GATE_SIGNING_SECRET locally and on Railway to the same private random value of at least 32 bytes.

Check [hosted health](https://pmorix-api-production.up.railway.app/api/health). The crmAtStartup flag reports the last boot-time read of the suite Contact property. This is independent of the database health check. The public GET endpoints expose only sample inventory and catalog information. Treat all POSTs as real submissions.

## Phase 2 local setup

Use Node 22.13+ and a recent HubSpot CLI. The active source directories are `src/app` and `src/cms`. From the project root, run the following commands.

```sh
npm --prefix proxy-server ci
npm --prefix proxy-server test
npm --prefix proxy-server run plan
hs project validate
npm --prefix proxy-server start
```

Check [local health](http://localhost:3000/api/health). The configured flag indicates token presence only. On a fresh checkout copy `proxy-server/.env.example` to `proxy-server/.env` if absent. Fill in PRIVATE_APP_ACCESS_TOKEN for the intended account, set ALLOWED_ORIGINS to exact frontend origins, and restart. Use a different JOURNAL_NAMESPACE per account. Never put tokens or signing secrets in HubL or browser code. CLI login and private app credentials are independent.

Inventory lives in `proxy-server/requests.sqlite` alongside the request journal. On first startup, the SQLite store builds three tables from `schemas/hubdb-schemas.json` and seeds each with three examples. Restarting preserves bookings and never reseeds existing tables. Times are UTC milliseconds. Example asset links use example.com. Replace them and sample pricing before taking real submissions.

Run `npm --prefix proxy-server run test:live` for read-only CRM and pipeline checks. Regular tests use simulated API responses and isolated databases. The provisioning script now manages only the Contact property group and seven fields. Use `npm --prefix proxy-server run provision` only for an account that needs these definitions.

## Phase 2 CMS

The Services and workshops page template uses two drag-and-drop modules. Configure API base URL in the theme editor. Both modules require the base layout's suite-api.js and suite-base.css. A HubSpot project validation does not render HubL. Preview the theme separately in a CMS environment before publishing.

## HTTP contract

The theme editor reads `src/cms/fields.json` as `theme.api_base_url`. HubSpot supports a choice selector here. The hosted Railway API is the default. Choose Local development for testing on localhost. Select /api only if a proxy is routed on the same domain. For a separately hosted backend, add its HTTPS API base URL as a choice, deploy, and select it in the theme editor. Hosted pages need an accessible HTTPS proxy and a matching origin. For local tests send JSON with an allowed Origin, email, and an optional empty website honeypot.

- GET /api/events returns upcoming events with remaining counts. The module refreshes every 30 seconds and after submission.
- GET /api/gated-assets lists public card fields only. Private URLs are loaded only after verification.
- GET /api/quote-catalog returns prices in USD cents. An empty catalog uses sample rates of $350 for a CRM audit, $900 for pipeline setup and $250 for training.
- POST /api/quote-submit accepts items such as `[{"sku":"basic","quantity":2}]` and an Idempotency-Key header of 8–128 letters, digits, underscores or hyphens. Set QUOTE_PRICES_CENTS to a JSON map such as `{"basic":1050}` and confirm DEAL_PIPELINE and DEAL_STAGE. The server calculates the amount and saves an itemized note.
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
