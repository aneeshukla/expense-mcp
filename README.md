# Expense MCP

An unofficial, provider-independent MCP server for personal expense workflows, starting with Splitwise. Personal-use development project with a v20 self-hosted ChatGPT Sites beta candidate; not a production or marketplace release.

## Personal ChatGPT Sites beta (v20)

For an independent private Site, start with [the v20 clean-install guide](integrations/sites/V20.md). Each person deploys their own Site and connects their own Splitwise account. Plus or Pro is required for personal Sites; Free/Go do not support Sites. No shared credentials or maintainer-operated service. The repository contains portable server code, tool schemas, quota transport and synthetic tests; a supported host binding and first-deployment acceptance tests are required. Do not enable live writes until these gates pass. The existing owner-only v19 deployment has been used for live bookkeeping, but the v20 fresh-install runtime is a separate beta requiring validation.

The Sites flow supports in-chat staging, fresh explicit approval, native write confirmation, verified receipts, bounded reads, duplicate safeguards and cross-chat recovery. No payments, transfers or settlements. See [v18](integrations/sites/V18.md) and [v19](integrations/sites/V19.md) for recovery semantics.

## Goals
- Exact monetary arithmetic and explicit multi-person shares.
- Account-scoped persistent source references and atomic write reservations.
- Human-approved expense creation, read-back verification and conservative timeout recovery.
- Provider adapters with capability discovery; no hardcoded groups or users.

## Local stdio development
Requires Node.js 22.13+. Run `npm install`, `npm test` and `npm start`. Configure SPLITWISE_API_KEY privately in your environment. Never commit credentials. The initial transport is stdio. Approve a pending expense using an interactive local terminal: npm run approve -- OPERATION_ID. A chat tool cannot approve its own write in this initial version.

The initial core tests and MCP startup smoke test passed on GitHub Actions. The local stdio workflow is a separate development preview; the Sites pilot does not validate local production use. Arithmetic supports recognized zero- and two-decimal currencies using runtime ICU metadata; unsupported codes or higher precision are rejected, never rounded. The provider's full currency catalog is not yet verified. Keep the same stable source reference for retries.

## Search and duplicate review
Use `search_expenses` for paginated filters and `check_duplicates` for possible matches against existing remote expenses. Before a local approved create, the CLI performs a fresh bounded scan and displays candidates; incomplete scans or changed candidates after confirmation block creation. Candidates are warnings rather than automatic deletions or silent suppression. Matching is scoped to the selected group, currency and a seven-day window on either side; it cannot guarantee remote uniqueness. An optional stable `sourceRef` of `order:ID` matches an existing `Order #ID` in expense notes. Distinct known order references are excluded from fuzzy matches. Offset pagination is best-effort if history changes concurrently.

## Incremental cache
`sync_expenses` fetches an initial full group history and then uses provider update timestamps with a 60-second overlap. Deletions remove cached records; `list_cached_expenses` exposes the last successful sync time. A failed or capped fetch cannot advance the watermark. The default cap is 10,000 records per sync; offset pagination can still miss changes if remote ordering shifts during a scan, so periodically run a full refresh. The cache is not used as a substitute for the live duplicate scan before approval.

## Expense changes
Use `preview_update_expense`, `preview_delete_expense` or `preview_restore_expense` to prepare a local plan; `get_mutation_status` reports its state. Run `npm run mutate -- MUTATION_ID` from an interactive local terminal and review the exact plan before typing UPDATE, DELETE or RESTORE. An unsent preview can be cancelled with `npm run mutate -- MUTATION_ID cancel`. For an ambiguous outcome, use `npm run mutate -- MUTATION_ID verify` to read the remote state without resending. This does not prove who made the observed change. For an interrupted sender, first ensure the original process has stopped, then use `npm run mutate -- MUTATION_ID verify-crash` and type the explicit confirmation. Only a matching observed state can resolve the operation; receipt ambiguity remains locked. Never force-unlock an uncertain mutation. Updates currently support description and exact amount/full shares for unchanged participants; changing currency, group, date, notes, receipts or settlements is not supported.

## Batch creation and recovery
Prepare each expense with `preview_expense`, then combine 1–20 distinct operation IDs with `preview_batch`. Run `npm run approve-batch -- BATCH_ID` in a trusted interactive terminal. Review every draft and duplicate warning, then type CREATE BATCH. Execution is sequential, with individual idempotency and verification. It stops on uncertain writes or new duplicate candidates; there is no rollback. After resolving an uncertain creation, explicitly review and approve again to continue; already verified items are skipped. Use `get_batch_status` to inspect partial results. `find_recovery_candidates` searches by saved provider ID or exact operation marker plus matching fields (up to 2,000 records); it does not retry, unlock or modify anything. Verify a chosen match through the existing local approval command. A missing or incomplete match does not establish that no expense was created.

## Local-only receipt attachment
On a supported POSIX system, configure `EXPENSE_MCP_RECEIPT_DIR` as an absolute, private (0700) directory outside the checkout. Run `npm run attach-receipt -- EXPENSE_ID FILENAME` in a trusted interactive terminal. Only direct regular files with PDF/PNG/JPEG/GIF signatures and at most 10 MiB are accepted; symlinks, hardlinks and traversal are refused. Signature checks are not malware scanning. Review the target and SHA-256 identity; type ATTACH to transmit the file to Splitwise. Only first attachments on known receipt-free expenses are supported. The local path and original filename are not transmitted; a generic filename is used. Receipt contents may contain sensitive metadata and may be visible to expense participants. File bytes never pass through an MCP tool or enter the operation database. Verification checks provider acknowledgment, attachment presence and tracked expense fields, not a downloaded byte-for-byte copy. Unknown outcomes remain locked for manual investigation; receipt replacement, download and automatic retry are disabled.

## Local package distribution preview (not published)
The development package remains marked private. Run `npm run check-package` to verify a dry-run npm package against an explicit source/documentation allowlist. A Dockerfile is provided for local preview builds; its context is restricted to listed source files and package metadata. Build with `docker build -t expense-mcp:dev .`. Without credentials, a local stdio client can discover the tools and calculate synthetic splits via `docker run --rm -i --network none expense-mcp:dev`. The image runs as a non-root user. Do not use real accounts in this preview; persistent private storage, secrets and interactive approval wiring for a real container deployment still need validation. No port, registry publishing or remote server is enabled.

Custom `EXPENSE_MCP_DB` paths must be absolute, outside the project, inside an owner-only directory, with private regular database and sidecar files. Existing unsafe paths are refused.

See ROADMAP.md, SECURITY.md, PRIVACY.md, AUDIT.md and NOTICE.md for scope, limitations and upstream attribution.

Not affiliated with Splitwise. Each user must comply with https://dev.splitwise.com/ developer terms and use only authorized credentials. Do not replicate or compete with the provider's product or exceed its limits.
