import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Supervisor } from '../../../packages/core/dist/supervisor.js';
import { createGateway } from '../../../packages/core/dist/gateway.js';

const supervisor = new Supervisor();
const config = { id: 'proof', name: 'Synthetic proof', runtime: 'process', command: process.execPath, args: [fileURLToPath(new URL('./server.mjs', import.meta.url))], secrets: { PROOF_CREDENTIAL: 'synthetic-proof-only' }, enabled: true };
const scope = { a: true, b: true };
const clients = [];
const read = async client => JSON.parse((await client.callTool({ name: 'proof__read', arguments: {} })).content[0].text);
const connect = async id => {
  const gateway = createGateway(supervisor, { name: 'proof-gateway', version: '1.0.0' }, { caller: id, agentId: id, allowServer: server => server === 'proof' && scope[id], toolPolicy: { readOnly: true } });
  const [gatewaySide, clientSide] = InMemoryTransport.createLinkedPair();
  await gateway.connect(gatewaySide);
  const client = new Client({ name: id, version: '1.0.0' }, { capabilities: {} });
  await client.connect(clientSide);
  clients.push(client);
  return client;
};
try {
  assert.equal((await supervisor.start(config)).state, 'ready');
  const a = await connect('a');
  const b = await connect('b');
  for (const client of [a, b]) {
    const names = (await client.listTools()).tools.map(t => t.name);
    assert(names.includes('proof__read'));
    assert(!names.includes('proof__write'));
    assert.deepEqual(await read(client), { value: 'synthetic', writes: 0 });
    await assert.rejects(client.callTool({ name: 'proof__write', arguments: {} }), /read-only/i);
  }
  console.log('PASS: both independently scoped clients list and call the same read-only tool; writes hidden and denied');
  scope.a = false;
  assert(!(await a.listTools()).tools.some(t => t.name === 'proof__read'));
  await assert.rejects(read(a), /not permitted/i);
  assert.deepEqual(await read(b), { value: 'synthetic', writes: 0 });
  console.log('PASS: live scope revocation hides and denies client A; client B still reads and no write ran');
  await supervisor.stop('proof');
  assert(!(await b.listTools()).tools.some(t => t.name === 'proof__read'));
  assert.equal((await supervisor.start(config)).state, 'ready');
  assert.deepEqual(await read(b), { value: 'synthetic', writes: 0 });
  await assert.rejects(read(a), /not permitted/i);
  console.log('PASS: stop removes tool; restart restores B access without restoring A access');
  const audit = supervisor.analytics().recent.reverse().map(({ client, tool, ok, blocked }) =>
    `${client} ${tool} ${blocked ?? (ok ? 'allowed' : 'failed')}`);
  assert.deepEqual(audit, ['a read allowed', 'a write policy', 'b read allowed', 'b write policy', 'b read allowed', 'b read allowed']);
  console.log(`Audit excerpt (caller, tool, outcome):\n${audit.join('\n')}`);
} finally {
  await Promise.all(clients.map(client => client.close()));
  await supervisor.stopAll();
}
