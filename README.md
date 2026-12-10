# Expense MCP

An unofficial, provider-independent MCP server for personal expense workflows, starting with Splitwise. Development preview; not a production release.

## Goals
- Exact monetary arithmetic and explicit multi-person shares.
- Account-scoped persistent source references and atomic write reservations.
- Human-approved expense creation, read-back verification and conservative timeout recovery.
- Provider adapters with capability discovery; no hardcoded groups or users.

## Development
Requires Node.js 22.13+. Run `npm install`, `npm test` and `npm start`. Configure SPLITWISE_API_KEY privately in your environment. Never commit credentials. The initial transport is stdio. Approve a pending expense using an interactive local terminal: npm run approve -- OPERATION_ID. A chat tool cannot approve its own write in this initial version.

The initial core tests and MCP startup smoke test passed on GitHub Actions. Live API access has not been tested. Only currencies with two decimal places are currently supported by the arithmetic. Keep the same stable source reference for retries.

## Search and duplicate review
Use `search_expenses` for paginated filters and `check_duplicates` for possible matches against existing remote expenses. Before a local approved create, the CLI performs a fresh bounded scan and displays candidates; incomplete scans block creation. Candidates are warnings rather than automatic deletions or silent suppression. Matching is scoped to the selected group, currency and a seven-day window on either side; it cannot guarantee remote uniqueness. An optional stable `sourceRef` of `order:ID` matches an existing `Order #ID` in expense notes. Distinct known order references are excluded from fuzzy matches. Offset pagination is best-effort if history changes concurrently.

## Incremental cache
`sync_expenses` fetches an initial full group history and then uses provider update timestamps with a 60-second overlap. Deletions remove cached records; `list_cached_expenses` exposes the last successful sync time. A failed or capped fetch cannot advance the watermark. The default cap is 10,000 records per sync; offset pagination can still miss changes if remote ordering shifts during a scan, so periodically run a full refresh. The cache is not used as a substitute for the live duplicate scan before approval.

## Expense changes
Use `preview_update_expense`, `preview_delete_expense` or `preview_restore_expense` to prepare a local plan; `get_mutation_status` reports its state. Run `npm run mutate -- MUTATION_ID` from an interactive local terminal and review the exact plan before typing UPDATE, DELETE or RESTORE. An unsent preview can be cancelled with `npm run mutate -- MUTATION_ID cancel`. For an ambiguous outcome, use `npm run mutate -- MUTATION_ID verify` to read the remote state without resending. This does not prove who made the observed change. A process crash in the sending state requires manual recovery; never force-unlock an uncertain mutation. Updates currently support description and exact amount/full shares for unchanged participants; changing currency, group, date, notes, receipts or settlements is not supported.

See ROADMAP.md, SECURITY.md, PRIVACY.md and NOTICE.md for scope, limitations and upstream attribution.

Not affiliated with Splitwise. Each user must comply with https://dev.splitwise.com/ developer terms and use only authorized credentials. Do not replicate or compete with the provider's product or exceed its limits.
