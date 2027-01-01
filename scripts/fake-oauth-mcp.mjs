// A stand-in for a hosted MCP server with browser sign-in: discovery, client
// registration, an approval page, the code exchange and the MCP endpoint. Used
// by smoke-connect.mjs, so no test needs a real account.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

export const startFake = async (port, { delay = 0, tools = 3 } = {}) => {
  const base = `http://localhost:${port}`;
  const state = { down: false, revoked: false, hold: false, delay };
  const codes = new Map();
  const wait = () => new Promise((r) => setTimeout(r, state.delay));
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const url = new URL(req.url, base);
      const json = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
      if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) return json(200, {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        userinfo_endpoint: `${base}/userinfo`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
      if (url.pathname === '/userinfo') return json(200, { sub: '1', email: 'sam@acme.test' });
      if (url.pathname === '/register') return json(201, { ...JSON.parse(raw), client_id: 'smoke' });
      if (url.pathname === '/authorize') {
        // Held: wait for a person, like a real approval page.
        if (state.hold && !url.searchParams.has('answer')) {
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end(`<a id="yes" href="${req.url}&answer=yes">Approve</a> <a id="no" href="${req.url}&answer=no">Deny</a>`);
        }
        const back = new URL(url.searchParams.get('redirect_uri'));
        back.searchParams.set('state', url.searchParams.get('state'));
        if (url.searchParams.get('answer') === 'no') back.searchParams.set('error', 'access_denied');
        else { const code = `code-${codes.size}`; codes.set(code, url.searchParams.get('code_challenge')); back.searchParams.set('code', code); }
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }
      if (url.pathname === '/token') {
        await wait();
        const form = new URLSearchParams(raw);
        const challenge = codes.get(form.get('code'));
        const good = challenge && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === challenge;
        codes.delete(form.get('code'));
        return good ? json(200, { access_token: 'smoke-access', token_type: 'Bearer', expires_in: 3600 }) : json(400, { error: 'invalid_grant' });
      }
      if (url.pathname === '/mcp') {
        if (req.headers.authorization !== 'Bearer smoke-access' || state.revoked) return json(401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
        if (state.down) return json(503, { error: 'down' });
        if (req.method !== 'POST') return json(405, {});
        const msg = JSON.parse(raw);
        if (msg.id === undefined) { res.writeHead(202); return res.end(); }
        await wait();
        if (msg.method === 'initialize') return json(200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
        if (msg.method === 'tools/list') return json(200, { jsonrpc: '2.0', id: msg.id, result: { tools: Array.from({ length: tools }, (_, i) => ({ name: `tool-${i}`, inputSchema: { type: 'object' } })) } });
        return json(200, { jsonrpc: '2.0', id: msg.id, result: {} });
      }
      return json(404, {});
    });
  });
  await new Promise((r) => server.listen(port, r));
  return { base, state, close: () => server.close() };
};
