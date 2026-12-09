# Security

Development preview only. Do not deploy publicly or use real credentials until reviewed. Report vulnerabilities privately using GitHub security reporting if enabled; do not include credentials or financial records in public issues.

Keep the Splitwise key in a private environment or secret manager. Treat it as full account access. Never commit keys, databases or logs. The initial server is stdio only; writes require a separate interactive terminal approval, bound to the stored immutable draft. No blind retries following a timeout. Do not assume exactly-once guarantees from the remote API. Back up the private database; losing it loses local idempotency history. Do not bypass an unknown operation with a new source reference. External/manual expenses and separate databases are not covered by the local uniqueness guarantee. Local system access is trusted; this is not yet a multi-tenant service.
