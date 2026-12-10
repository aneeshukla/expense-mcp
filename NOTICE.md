# Attribution

This project builds on ideas and planned integration work from:
- Chris Hall, [chrischall/splitwise-mcp](https://github.com/chrischall/splitwise-mcp), MIT, Copyright (c) 2026 Chris Hall. API tools, confirmation and receipt/batch workflows.
- Vishnu Jayavel, [vishnujayvel/splitwise-mcp](https://github.com/vishnujayvel/splitwise-mcp), MIT, Copyright (c) 2025 Vishnu Jayavel. Persistent cache, reservations, duplicate matching and order tracking.

The development starter is a new provider-independent implementation inspired by these designs, not a completed merge of their source. Retain full upstream license notices in future ports and document source revisions and modifications. No endorsement or affiliation is implied.

## Reviewed upstream revisions
- Chris Hall: [efab2fbd](https://github.com/chrischall/splitwise-mcp/tree/efab2fbd9edea57aa7e165a36ca9ec292a07be9e) — reviewed expense tool filtering, pagination and preview duplicate warnings in src/tools/expenses.ts.
- Vishnu Jayavel: [31419162](https://github.com/vishnujayvel/splitwise-mcp/tree/314191620a8a41e92e3fe3f73193a2866f75956b) — reviewed cache.py and tools.py duplicate matching, order references and incremental watermark design.
Our search and duplicate scan are new TypeScript implementations of these ideas; not a full source audit or literal merge.

The mutation design also reviews the update, delete and restore endpoints in the pinned Chris Hall revision, src/tools/expenses.ts lines 403–532. The implementation is new and uses an independent local approval and mutation journal rather than importing upstream confirmation logic.

Batch and receipt work reviewed the pinned upstream expense tool multipart flow and src/tools/_receipt.ts, including the receipt form field and provider acknowledgement behavior. Our implementation is new, limits receipts to local human-operated upload, and uses the existing operation/mutation journals. The upstream full audit remains outstanding.
