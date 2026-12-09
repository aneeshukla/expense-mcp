import { homedir } from 'node:os';
import { join } from 'node:path';
import { SplitwiseProvider } from './providers/splitwise.ts';
import { Store } from './store.ts';
import { ExpenseService } from './service.ts';
export function service(){return new ExpenseService(new SplitwiseProvider(process.env.SPLITWISE_API_KEY??''),new Store(process.env.EXPENSE_MCP_DB??join(homedir(),'.expense-mcp','operations.db')));}
