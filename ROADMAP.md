# Roadmap

## v0.1 — development preview
- [x] Provider contract and first Splitwise adapter (local starter).
- [x] Exact decimal shares, persistent reservations and account scope (local starter).
- [x] Local interactive human approval; verify by remote ID; uncertain writes never blindly retried (local starter).
- [ ] Publish starter and verify CI and MCP transport.
- [ ] Pin upstream commit SHAs and audit full upstream source.
- [ ] Port broad read/write coverage, expense search, receipt and batch features from Chris Hall.
- [ ] Port incremental sync, order references and fuzzy matching from Vishnu Jayavel; fuzzy matches must be warnings, not silent blocks.
- [ ] Verify currency-specific precision, concurrent processes, crash recovery, existing remote duplicates and input validation.
- [ ] Test against authorized sandbox or controlled personal account only after review.
- [ ] Verify actual ChatGPT connection and user-mediated approval support.

## Later
Provider registry, capability-based APIs, I Hate Money/Settle Up adapters, remote auth, Docker, npm and MCP registry. Review each provider's terms before enabling it. No personal transaction data or email integration in the public core.
