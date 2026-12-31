import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

// A synthetic credential gates this local fixture, not a real provider.
if (process.env.PROOF_CREDENTIAL !== 'synthetic-proof-only') throw new Error('missing synthetic credential');
let writes = 0;
const server = new McpServer({ name: 'security-proof-fixture', version: '1.0.0' });
server.registerTool('read', {
  description: 'Read synthetic state.', inputSchema: {},
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}, async () => ({ content: [{ type: 'text', text: JSON.stringify({ value: 'synthetic', writes }) }] }));
server.registerTool('write', {
  description: 'Change synthetic state.', inputSchema: {},
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
}, async () => { writes++; return { content: [{ type: 'text', text: 'written' }] }; });
await server.connect(new StdioServerTransport());
