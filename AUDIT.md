# Release-readiness review — development preview

Scope: targeted review of our current currency arithmetic, create/approve/reconcile flows, private database handling, batch/mutation journals, provider response handling, receipt boundary and MCP exposure. This is not an independent security assessment or a full upstream audit. Public API contract reviewed at https://dev.splitwise.com/; no real account data or credentials used.

| Finding | Disposition |
| --- | --- |
| Single create duplicate candidates can change during review | Recheck after approval; changes/incomplete scan block submission. Residual remote race remains. |
| Two-decimal arithmetic allows invalid fractional zero-decimal currencies | Use recognized runtime ICU currency scale, reject unsupported scales and invalid fractional shares, revalidate legacy drafts. Provider API documents two-decimal maximum. |
| Reconciliation could accept a different ID after a known response | Bind to recorded ID, verify hash, require exact marker line and exclude known settlement records. |
| Runtime DB could be configured inside checkout or shared directory | Absolute out-of-project path, owner-only parent and regular file/sidecar checks. Existing unsafe custom paths fail closed. Trusted local OS remains a requirement. |
| Interrupted mutation in sending state could never be reconciled | Local operator explicitly confirms original sender stopped; only exact observed desired state may resolve, never resend. Receipt ambiguity remains locked. |
| Concurrent processes not covered by tests | Add real shared-file SQLite subprocess contention and reopen tests. |

## Release blockers / residual risk

- No actual provider credentials or live contract test; provider response formats, pagination/deletions, rate limits and receipt behavior must be validated.
- No provider conditional write or exactly-once guarantee. Other clients can race after checks. A matching post-state does not establish who performed the mutation.
- Currency list and scale use ICU metadata, not verified against the provider's entire currency catalog. Nonzero scales other than two are refused; no rounding.
- Uncertain writes without positive matching evidence remain locked; receipt byte verification, replacement and full recovery are outstanding.
- Database and receipts are not encrypted by the application; OS permissions and disk encryption are required. No remote auth, tenant isolation, client approval protocol or public server deployment implemented.
- CI secret/path checks are not comprehensive PII detection; public source review and synthetic-only policy are mandatory.
- Full upstream code audit, dependency lockfile/reproducible packaging, static typecheck, full failure-mode testing and independent review remain open.

Do not introduce real credentials or private records into GitHub or CI. Do not expose the current local stdio server as a public service.

## Packaging preview
Explicit npm file allowlist and Docker build context allowlist added. CI validates npm package contents with a dry run and attempts a non-root, network-disabled Docker MCP handshake using synthetic inputs. Package remains private; no npm or container registry release. Dependency resolution is not yet reproducibly locked and the base image is not digest-pinned. Do not treat this preview as a production deployment.
