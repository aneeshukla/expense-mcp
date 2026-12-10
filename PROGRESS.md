# Development progress

## 2026-12-10 (IST) — initial development preview
Published provider interface, Splitwise read/create adapter, persistent SQLite operation journal, exact two-decimal share arithmetic, preview reservation, local human approval CLI, verification and conservative reconciliation. Seven core tests passed locally on Node 22.16; GitHub blob hashes for the original starter source files, package.json and tests matched the tested local version before the dependency update. CI run 48377151205 passed all seven core tests on Node 22 and 24, but failed overall due to a high-severity Zod advisory (GHSA-mrhx-c7xc-m3w5). Upgraded Zod to 4.6.7, kept the mandatory dependency audit, and added an actual MCP stdio smoke test. The updated CI run is not yet verified. No real credentials or account writes used.

## Next work
1. Pin and inspect both upstream source revisions; preserve attribution.
2. Port search, remote duplicate matching, incremental sync and broader expense operations; retain capability-specific interfaces.
3. Add integration tests for actual MCP stdio startup, API contract, multi-process races and crash recovery. Review monetary precision for currency-specific scales.
4. Verify dependencies and CI, then controlled read-only API test.
5. Investigate ChatGPT Plus integration and a trusted user approval mechanism. Do not expose an agent-callable approve tool without a genuine approval channel.

This is a new starter inspired by the two upstream implementations, not yet their full integration. No npm publication or production deployment. Personal email workflows are out of scope.

## 2026-12-10 (IST) — remote search and duplicate review
Baseline CI run 48377348605 completed successfully after dependency patch, including actual stdio smoke test. Pinned both upstream revisions in NOTICE.md and inspected relevant expense/cache modules. Added provider date filters, bounded paginated search, exact amount/currency and fuzzy text matching, order-reference matching, and fresh remote duplicate review before local approval. Incomplete duplicate scans refuse creation. Added five search tests and expanded MCP discovery test to 11 tools. New CI result must still be verified. Offset pagination may be affected by concurrent remote changes; checks are scoped to seven days and one group/currency, not a global uniqueness guarantee. No live credentials used. Remaining: incremental cache, broader expense/receipt/batch operations, currency scale, cross-process/crash tests, live read-only test, secure ChatGPT integration. No release yet.

## 2026-12-10 (IST) — incremental cache
Search integration CI run 48447328374 passed both Node 22 and 24 jobs (12 core/search tests, MCP handshake, security audit). Added account/group scoped SQLite cache, initial full sync and incremental updated_after/updated_before with 60-second overlap; complete batches commit atomically with generation check, failed/capped batches leave watermark unchanged, remote deletions remove cached entries. Added three cache tests and two MCP tools (13 total). CI run 48447557338 completed successfully on Node 22 and 24, including 15 core/search/cache tests, MCP smoke test and high-severity dependency audit. Limitations: max 10,000 records per sync, offset pagination best effort, provider-specific deletion contract untested. Live duplicate review remains separate from cached reads. No API credentials or live expense writes.
