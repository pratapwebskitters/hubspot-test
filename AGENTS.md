# AGENTS.md — HubSpot CMS + CRM + SQLite Guardrails

## 1. MCP & Schema Verification
- Always query the `HubSpotDev` MCP server before generating `hsproject.json`, `app-hsmeta.json`, `serverless.json`, or `fields.json`.
- Validate the project using `hs project validate` after every structural or config change.

## 2. SQLite inventory
- Use the SQLite store in proxy-server/db for events, booking slots, and gated assets. Keep Contact and Deal operations in HubSpot CRM.
- Never expose resource_url in public JSON. Verify signed identity, Contact and lifecycle access on the server before returning a gated URL.
- Reserve capacity with a conditional update inside a SQLite transaction. Check status, date and capacity. Never hold the database transaction open across CRM calls.
- Preserve the replay journal and inventory together. Never reset existing counts when starting or seeding.

## 3. CRM & Security Rules
- Always upsert Contacts by `email` (search first -> update if found, create if not).
- Never hardcode Private App tokens or API keys; read from `process.env.PRIVATE_APP_ACCESS_TOKEN`.
- Keep all endpoints idempotent and validate/sanitize all request payloads.
