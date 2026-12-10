# Portable CRUD integration handoff
The existing Node implementation remains the reference for actual provider mutations:
- src/service.ts: create, immutable source reservation, remote ID and marker, read-back.
- src/mutations.ts: update description/amount/full shares (unchanged participants), soft-delete, restore, stale-revision checks and recovery.
- src/batch.ts: sequential creation, per-item states, duplicate recheck and stop-on-uncertainty.
- src/providers/splitwise.ts: documented provider endpoints.
- src/approve.ts, src/mutate.ts, src/approve-batch.ts: trusted interactive local approval.

`expense-plans.ts` shares the domain validator and uses only portable Web APIs. It has no network, credentials, storage, approval side effects or provider mutation capability. The synthetic tests cover all five plan types, canonical digest, stale revision and result verification. The module is not a drop-in replacement for the local journal or a live Site write implementation.

## Site adapter checklist (only for a permitted deployment)
- Preserve all v10 reads and previews; private owner-only access; no payment or settlement tools.
- Wire the portable planner to validated server-owned snapshots; never trust a caller-supplied snapshot, identity, digest or approval flag as evidence of authorization.
- Use a separate trusted owner interaction to approve exactly the persisted plan and digest. A model-callable approval function alone is insufficient. Bind owner/account, plan kind, target, payload hash and expiry; compare the exact stored bytes before executing.
- Use atomic durable compare-and-set to reserve each create source reference and each mutation target. Consume approval once before any provider submission. Only one executor may transition to sending. Persist uncertain/sending state and remote ID; read back and reconcile, never auto-retry.
- For creation, verify complete duplicate search (including ungrouped semantics) and verified participant membership; reject ambiguous duplicate candidates until resolved. Batch up to 20; stop after the first unresolved item, never resubmit verified items.
- For update/delete/restore, re-read and compare the revision immediately before submission; provider offers no documented conditional write guarantee. Verify desired state and unchanged fields, preserve notes, comments, receipts and other provider fields. The portable snapshot deliberately excludes notes, receipt URLs and contact information; the local mutation implementation checks additional fields. Add transient verification as required without exposing or persisting those fields unnecessarily.
- Verify logical response as well as HTTP status, then read back using the exact returned ID. Do not treat a delete request followed by an unverified 404 as success.
- Account for all provider calls (preflight, scan, write, verification) under the configured cap. No retry if quota is exhausted; retain uncertain state. Do not break v10's read fallback.
- Use fixed endpoints, bounded responses, timeouts and no redirects; confirm Worker runtime compatibility. Never forward bearer tokens across destinations.
- Validate only with fictional fixtures until the actual platform permits live mutation and the user approves the specific records. Do not add live mutation endpoints to a Site where permission is unresolved. Local CLI remains supported independently.

## Minimal deployment instruction
Import the portable planner and domain validator from the public repository, and reuse the current private Site's owner enforcement and deployment checks. Keep v10 live reads. Deploy synthetic-only CRUD previews and tests if allowed; do not connect these mutation paths to the real provider unless the applicable hosting terms clearly permit this use. No real account data in the public repository. Report what was deployed and whether actual live writes are available, rather than equating synthetic success with live functionality.

## Sources
- https://dev.splitwise.com/ (create_expense, update_expense, delete_expense, undelete_expense)
- https://openai.com/policies/chatgpt-sites-terms/ (sections 2.5(e), 3.3)
