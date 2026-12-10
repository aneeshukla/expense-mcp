# Privacy and public-repository boundaries

This is a self-hostable development project. Source, tests, documentation and CI must use invented examples and public technical information only. Never commit real transactions, account or group identifiers, names from financial records, receipts, exported emails, tokens, private configuration, database files, logs, or screenshots from personal accounts. Do not paste such material into public issues or pull requests.

Runtime data is not source code. Keep credentials in a local secret store/environment and use the owner-only local database outside the checkout. CI must run without provider credentials, using synthetic mocks. Do not use real account data for demonstrations, fixtures, snapshots or bug reports. No telemetry is implemented by this project.

The server intentionally returns expense information to the configured MCP client when requested; connecting an external AI client therefore shares the requested data with that client under its own privacy settings. The Splitwise adapter sends authorized requests to Splitwise. Do not enable remote hosting, external logging or live credentials without reviewing the data flow and obtaining the account owner's explicit authorization. Local SQLite is not encrypted by this application; use OS disk encryption and trusted local access. Terminal approval output may contain expense details; never capture it in public logs or CI.

Ignore rules and CI checks are defense in depth, not a guarantee that sensitive data cannot be committed. Review every diff before publishing; revoke and rotate any exposed key immediately.
