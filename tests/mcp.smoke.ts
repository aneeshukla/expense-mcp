import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
test('MCP handshake, tool discovery and split calculation without credentials', {timeout:15000}, async()=>{
  const env={...process.env};delete env.SPLITWISE_API_KEY;
  const transport=new StdioClientTransport({command:process.execPath,args:['--experimental-strip-types','src/server.ts'],env:Object.fromEntries(Object.entries(env).filter((entry):entry is [string,string]=>typeof entry[1]==='string')),stderr:'pipe'});
  const client=new Client({name:'smoke-test',version:'0.1.0'});
  try{
    await client.connect(transport);
    const result=await client.listTools();
    assert.equal(result.tools.length,13);
    assert.ok(result.tools.some(t=>t.name==='preview_expense'));
    assert.ok(result.tools.some(t=>t.name==='search_expenses'));
    assert.ok(result.tools.some(t=>t.name==='check_duplicates'));
    assert.ok(result.tools.some(t=>t.name==='sync_expenses'));
    assert.ok(result.tools.some(t=>t.name==='list_cached_expenses'));
    assert.ok(!result.tools.some(t=>t.name==='create_expense'||t.name==='approve_expense'));
    const split=await client.callTool({name:'calculate_equal_split',arguments:{amount:'10.01',userIds:['1','2'],payerId:'1'}});
    assert.notEqual(split.isError,true);
    assert.ok(JSON.stringify(split).includes('5.01'));
  } finally {await client.close();}
});
