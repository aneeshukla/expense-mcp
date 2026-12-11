# v12 execution adapter handoff

The generic implementation now includes:
- `expense-plans.ts`: canonical plans and exact verification.
- `live-adapter.ts`: D1-backed execution of owner-approved create, update, soft-delete, restore and sequential batch-create, using the existing `ExpenseProvider` contract.
- `../../src/providers/splitwise.ts`: real Splitwise endpoint implementation, injected fetch transport; requires Node-compatible Buffer or a portable TextDecoder equivalent.
- `../../tests/site-live-adapter.test.ts`: fictional provider and SQLite-backed D1 test double.

The repository contains no private Site source, account IDs, secrets or actual expense records. This is a generic execution adapter, not a built private Site release.

## Exact private runtime wiring (remaining work)
1. Instantiate `SiteExecutionAdapter` with the existing private D1 binding, existing quota-enforced Splitwise provider (or the shared provider with quota-enforced fixed-origin fetch), and a trusted host implementation. The provider must supply actual account ID, group membership, friends, paginated records, payment classification, deletion status, revision and receipt-presence metadata. Never substitute synthetic data for these checks.
2. Run `migrate()` once against the private D1 database; it creates only namespaced v12 tables/indexes. Preserve v11 reads, controls and synthetic previews. Keep the live-write switch off by default.
3. Expose model-callable live **preview** tools using `previewCreate(draft)`, `previewBatch(drafts)`, `previewExisting(id,kind,patch)` and scoped status. The preview stores the actual immutable plan. It does not mutate Splitwise. Keep existing synthetic names distinct. Return an owner review link through the existing private UI.
4. Wire `requireOwner()` to the trusted authenticated Site dispatcher and configured account identity; verify both on every route. Wire `writesEnabled()` to the private control, not model arguments. Wire `verifyOwnerReview(review,identity)` to the existing single-use owner review mechanism, binding exact operation ID, digest, owner/account, expiry, anti-CSRF and confirmation of already-incurred expense bookkeeping. The actual owner must see the exact plan. Never expose `approveAndExecute` as a model-callable tool or let an MCP-provided boolean authorize a write.
5. Call `approveAndExecute(id)` exclusively from that trusted owner approval handler. It atomically claims the journal, verifies membership/duplicate scan or current revision, sends only the ordinary expense endpoint, and reads back the result. Preserve existing quota and transport guards on **every** call, including write and read-back. Existing quota can constrain batch size; reserve sufficient headroom for submission and read-back before enabling a batch. No automatic quota increase or retry. Keep the owner switch and emergency disable operational.
6. Expose owner-only status/cancel and read-only reconciliation via `reconcileUnknown(id,observedRemoteId?)` only for uncertain outcomes. Never unlock interrupted sending rows automatically. Blocked/partial reservations stay reserved for manual resolution; expired unsent previews can be cancelled to release their source references.
7. Run only private runtime smoke checks: identity rejection, D1 migration, private review binding/replay denial, disabled-write gate and synthetic/mock provider read-back. Do not issue live mutations during deployment. Enable the owner control only if the specific use is permitted and the user approves. The user will test real operations separately.

## Limitations and safeguards
- One unresolved send locks the provider account; source-reference uniqueness is durable. Batches stop at first blocked or uncertain item; no blind retries. The adapter does not offer duplicate overrides or retry partial batches.
- Existing expense edits support description and amount with full shares, unchanged participants. Ordinary expenses must be classified as non-payment and include the owner. No payments, transfers, settlements, attachments or new free-form notes.
- Existing notes and receipt presence are checked via digest; receipt contents/comments are not verified. Minimal provider patches must preserve fields. Splitwise does not offer documented conditional write guarantees, so concurrent external changes remain a risk despite immediate revision checks.
- The tests exercise SQL using SQLite and fictional responses, not the real private D1 runtime, identity mechanism, quota system or Splitwise account. Private runtime binding and deployment smoke tests remain indispensable.
- Respect applicable Sites Terms and third-party requirements. Support's distinction between bookkeeping and payment functionality does not constitute blanket approval of a specific integration.

Sources: https://dev.splitwise.com/ and https://openai.com/policies/chatgpt-sites-terms/
