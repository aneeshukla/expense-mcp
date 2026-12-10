# Roadmap

## v0.1 — development preview
- [x] Provider contract and first Splitwise adapter.
- [x] Exact decimal shares, persistent reservations and account scope.
- [x] Local interactive human approval; verify by remote ID; uncertain writes never blindly retried.
- [x] Publish starter source.
- [x] Verify initial CI and MCP transport.
- [x] Verify updated CI after search integration.
- [x] Verify CI after incremental cache integration.
- [x] Pin upstream commit SHAs and review relevant search/cache modules.
- [ ] Audit full upstream source.
- [x] Implement bounded paginated expense search inspired by Chris Hall.
- [x] Implement guarded expense description/amount/share updates and soft-delete/restore (synthetic tests; live provider contract unverified).
- [x] Implement sequential approved batch creation with stop-on-failure and resumable per-item status.
- [x] Implement read-only recovery candidate discovery for uncertain creates and durable returned IDs.
- [x] Implement guarded local-only first receipt attachment with file identity binding and presence verification.
- [x] Verify batch, recovery and receipt code CI (run 48452364806).
- [ ] Implement receipt download/replacement, remote byte verification, additional mutation fields and crash recovery for sending-state mutations.
- [x] Verify CI for mutation and privacy gate integration.
- [x] Implement bounded remote duplicate review, order references and fuzzy matching inspired by Vishnu Jayavel; candidates are warnings.
- [x] Implement bounded incremental sync with account/group-scoped watermark and deletion handling.
- [ ] Test real provider pagination/deletion contract and resumable large histories.
- [x] Implement zero/two-decimal currency validation, single-create duplicate recheck, private DB path checks and explicit interrupted-mutation recovery.
- [x] Verify hardening CI (run 48454439131; 46 core tests plus MCP smoke).
- [x] Add npm package allowlist and non-root Docker preview; registry publication disabled.
- [x] Verify package allowlist and isolated non-root Docker preview (run 48454706978).
- [ ] Lock dependencies and pin production base image.
- [ ] Finish live currency catalog, provider race/failure and full audit work.
- [ ] Test against authorized sandbox or controlled personal account only after review.
- [ ] Verify actual ChatGPT connection and user-mediated approval support.

## Later
Provider registry, capability-based APIs, I Hate Money/Settle Up adapters, remote auth, Docker, npm and MCP registry. Review each provider's terms before enabling it. No personal transaction data or email integration in the public core.
