# Privacy and public-repository boundaries

This is a self-hostable development project. Source, tests, documentation and CI must use invented examples and public technical information only. Never commit real transactions, account or group identifiers, names from financial records, receipts, exported emails, tokens, private configuration, database files, logs, or screenshots from personal accounts. Do not paste such material into public issues or pull requests.

Runtime data is not source code. Keep credentials in a local secret store/environment and use the owner-only local database outside the checkout. CI must run without provider credentials, using synthetic mocks. Do not use real account data for demonstrations, fixtures, snapshots or bug reports. No telemetry is implemented by this project.

The server intentionally returns expense information to the configured MCP client when requested; connecting an external AI client therefore shares the requested data with that client under its own privacy settings. The Splitwise adapter sends authorized requests to Splitwise. Do not enable remote hosting, external logging or live credentials without reviewing the data flow and obtaining the account owner's explicit authorization. Local SQLite is not encrypted by this application; use OS disk encryption and trusted local access. Terminal approval output may contain expense details; never capture it in public logs or CI.

Ignore rules and CI checks are defense in depth, not a guarantee that sensitive data cannot be committed. Review every diff before publishing; revoke and rotate any exposed key immediately.

## Receipt and batch boundaries
Receipt selection and upload are restricted to an explicitly operated local terminal, using a configured private directory outside the project. No MCP tool reads arbitrary files, uploads receipt bytes or accepts a receipt path. Only file metadata and its hash are stored locally for approval; the file is sent to the official provider only after the local operator confirms. The original filename and path are not sent. Embedded file contents and metadata are not redacted; participants may see the uploaded receipt. Never enable this workflow with real files until the provider data flow has been reviewed and authorized. Batch previews, statuses and approval output can contain financial data; never capture them in public logs, fixtures or issue reports.

Custom database locations are required to be absolute and outside the project, with owner-only directory and database/sidecar files. This is defense in depth, not filesystem encryption or protection against malicious local processes running as the same user.

## Private Sites beta

Each owner uses a separate owner-only Site and durable private journal; never clone another user's database or configuration. The Site processes only minimized authorized Splitwise bookkeeping data and original transaction reference identifiers. The portable code has no telemetry. The hosting platform and provider have their own terms and data handling. Do not send card data, bank statements, receipt files or credentials into Site tools or chat; use the private server-secret mechanism. Review hosting/privacy settings, account access and data retention before enabling reads. No public sharing or third-party collection. See integrations/sites/V20.md for mandatory deployment checks.
