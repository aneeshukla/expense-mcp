# Expense MCP

An unofficial, provider-independent MCP server for personal expense workflows, starting with Splitwise. Development preview; not a production release.

## Goals
- Exact monetary arithmetic and explicit multi-person shares.
- Account-scoped persistent source references and atomic write reservations.
- Human-approved expense creation, read-back verification and conservative timeout recovery.
- Provider adapters with capability discovery; no hardcoded groups or users.

## Development
Requires Node.js 22.13+. Run `npm install`, `npm test` and `npm start`. Configure SPLITWISE_API_KEY privately in your environment. Never commit credentials. The initial transport is stdio. Approve a pending expense using an interactive local terminal: npm run approve -- OPERATION_ID. A chat tool cannot approve its own write in this initial version.

Seven core tests passed locally on Node 22.16, with published source and test blob hashes checked. MCP startup and live API access have not been tested. Only currencies with two decimal places are currently supported by the arithmetic. Keep the same stable source reference for retries; pre-existing expenses entered elsewhere are not yet deduplicated.

See ROADMAP.md, SECURITY.md and NOTICE.md for scope, limitations and upstream attribution.

Not affiliated with Splitwise. Each user must comply with https://dev.splitwise.com/ developer terms and use only authorized credentials. Do not replicate or compete with the provider's product or exceed its limits.
