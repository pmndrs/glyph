import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The relay alone, with made-up sites and pages: it only has to match, pass on, time out and refuse.
const script = fileURLToPath(new URL('../scripts/relay.mts', import.meta.url));
const port = 4873;
const relay = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port) };
const TOOLS = {
  serverInfo: { name: 'quarry', version: '1' },
  instructions: 'Dig.',
  tools: [{ name: 'dig', inputSchema: { type: 'object' } }],
};
/** Two sites that have nothing to do with each other, each publishing its own tools. */
const quarry = createServer((request, response) => {
  if (request.url === '/agent/tools.json')
    return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(TOOLS));
  response.writeHead(302, { location: 'http://example.com/' }).end();
});
let site = '';
const OTHER = 'http://orchard.test';

before(async () => {
  await new Promise<void>((listening) => quarry.listen(0, '127.0.0.1', listening));
  site = `http://127.0.0.1:${(quarry.address() as AddressInfo).port}`;
  execFileSync(process.execPath, [script, 'stop'], { env });
  execFileSync(process.execPath, [script, 'start'], {
    env: { ...env, SITES: JSON.stringify({ quarry: [site, 'https://*.quarry.test'], orchard: [OTHER] }) },
    stdio: 'inherit',
  });
});
after(() => {
  execFileSync(process.execPath, [script, 'stop'], { env });
  quarry.close();
});

const name = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
interface Req {
  t: string;
  id: string;
  answer: boolean;
  method: string;
  base: string;
  path: string;
  query: string;
  body: string;
}
/** A page, as far as the relay can tell: a socket that answers what it is sent. */
class Page {
  readonly socket: WebSocket;
  readonly got: Req[] = [];
  readonly peers: unknown[] = [];
  answers: ((request: Req) => object | undefined) | undefined = ({ path }) => ({
    status: 200,
    type: 'text/plain',
    body: `seen ${path}`,
  });
  #heard: (() => void) | undefined;
  constructor(session: string, origin = site, under = 'quarry') {
    this.socket = new WebSocket(`${relay.replace('http', 'ws')}/${under}/ws?s=${session}`, {
      headers: { origin },
    } as never);
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as Req;
      if (message.t !== 'req') this.peers.push(message);
      else {
        this.got.push(message);
        const answer = this.answers?.(message);
        if (answer !== undefined && message.answer)
          this.socket.send(JSON.stringify({ t: 'res', id: message.id, ...answer }));
      }
      this.#heard?.();
    });
  }
  open(): Promise<this> {
    return new Promise((opened, refused) => {
      this.socket.addEventListener('open', () => opened(this));
      this.socket.addEventListener('close', (event) => refused(new Error(`closed ${event.code}`)));
      this.socket.addEventListener('error', () => refused(new Error('refused')));
    });
  }
  /** Resolves when the page has heard something more. */
  heard(): Promise<void> {
    return new Promise((heard) => (this.#heard = heard));
  }
  close(): Promise<void> {
    return new Promise((closed) => {
      this.socket.addEventListener('close', () => closed());
      this.socket.close();
    });
  }
}
const rpc = async (
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; session: string | null; json: any }> => {
  const response = await fetch(`${relay}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    session: response.headers.get('mcp-session-id'),
    json: text === '' ? undefined : JSON.parse(text),
  };
};

test('a request reaches the page as it came, and the answer comes back as the page gave it', async () => {
  const session = name();
  const page = await new Page(session).open();
  const response = await fetch(`${relay}/quarry/s/${session}/do/3/dig?depth=2&x=%20y`, {
    headers: { accept: 'text/x-any' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), 'seen /do/3/dig');
  assert.deepEqual(
    { ...page.got[0], id: undefined, t: undefined },
    {
      id: undefined,
      t: undefined,
      answer: true,
      method: 'GET',
      base: `${relay}/quarry/s/${session}`,
      path: '/do/3/dig',
      query: '?depth=2&x=%20y',
      accept: 'text/x-any',
      type: '',
      body: '',
    },
  );
  page.answers = () => ({
    status: 418,
    type: 'image/jpeg',
    body: Buffer.from([255, 216, 1]).toString('base64'),
    base64: true,
  });
  const posted = await fetch(`${relay}/quarry/s/${session}/x`, {
    method: 'POST',
    body: '{"a":1}',
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(posted.status, 418);
  assert.equal(posted.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await posted.arrayBuffer())], [255, 216, 1]);
  assert.equal(page.got[1]!.body, '{"a":1}');
  await page.close();
});

test('with no page the answer is a link at once, and a wait is answered when a page comes', async () => {
  const session = name();
  const began = performance.now();
  const none = await (await fetch(`${relay}/quarry/s/${session}/anything`)).text();
  assert.ok(performance.now() - began < 2000);
  assert.equal(none.split('\n')[0], `No page is open for session ${session}.`);
  assert.ok(
    none.includes(`${site}/#s=${session}`) &&
      none.includes(`${relay}/quarry/s/${session}/wait?n=`) &&
      none.includes(`${site}/skill.md`),
  );
  const made = await (await fetch(`${relay}/quarry/s/new`)).text();
  const proposed = /#s=([\w-]{22})\n/u.exec(made)![1]!;
  const waiting = fetch(`${relay}/quarry/s/${proposed}/wait?n=1`).then((response) => response.text());
  const page = await new Page(proposed).open();
  assert.equal(await waiting, 'seen /wait');
  await page.close();
});

test('every page on a session is sent a request, the one used last answers, and pages can speak to each other', async () => {
  const session = name();
  const first = await new Page(session).open();
  const second = await new Page(session).open();
  second.answers = () => ({ status: 200, type: 'text/plain', body: 'second' });
  assert.equal(await (await fetch(`${relay}/quarry/s/${session}/a`)).text(), 'second');
  assert.deepEqual([first.got[0]!.answer, second.got[0]!.answer], [false, true]);
  const told = second.heard();
  first.socket.send(JSON.stringify({ t: 'peer', kind: 'hello' }));
  await told;
  assert.deepEqual(second.peers, [{ t: 'peer', kind: 'hello' }]);
  assert.deepEqual(first.peers, []);
  // The person turns to the first page.
  first.socket.send(JSON.stringify({ t: 'active' }));
  first.answers = () => ({ status: 200, type: 'text/plain', body: 'first' });
  const pinged = first.heard();
  second.socket.send(JSON.stringify({ t: 'peer', kind: 'after' }));
  await pinged;
  assert.equal(await (await fetch(`${relay}/quarry/s/${session}/b`)).text(), 'first');
  await first.close();
  await second.close();
});

test('a page that reloads while it works is asked again when it is back', async () => {
  const session = name();
  const page = await new Page(session).open();
  page.answers = undefined;
  const asked = page.heard();
  const pending = fetch(`${relay}/quarry/s/${session}/slow`).then((response) => response.text());
  await asked;
  await page.close();
  const back = await new Page(session).open();
  assert.equal(await pending, 'seen /slow');
  assert.equal(back.got[0]!.answer, true);
  await back.close();
});

test('sites are kept apart, and only a site’s own pages may connect', async () => {
  const session = name();
  const page = await new Page(session).open();
  assert.match(await (await fetch(`${relay}/orchard/s/${session}/a`)).text(), /^No page is open/u);
  assert.equal(page.got.length, 0);
  assert.ok((await (await fetch(`${relay}/orchard/s/${session}/a`)).text()).includes(`${OTHER}/#s=${session}`));
  await assert.rejects(new Page(session, OTHER).open());
  await assert.rejects(new Page(session, 'http://evil.test').open());
  await (await new Page(name(), 'https://a.quarry.test').open()).close();
  await assert.rejects(new Page('short').open());
  assert.equal((await fetch(`${relay}/nowhere/s/${session}/a`)).status, 404);
  assert.equal(
    (await fetch(`${relay}/quarry/s/${session}/a`, { headers: { origin: 'http://evil.test' } })).status,
    403,
  );
  assert.equal((await fetch(`${relay}/quarry/s/short/a`)).status, 404);
  assert.equal((await fetch(`${relay}/quarry/s/${session}/a`, { method: 'DELETE' })).status, 405);
  assert.equal(
    (await fetch(`${relay}/quarry/s/${session}/a`, { method: 'POST', body: 'x'.repeat(70_000) })).status,
    413,
  );
  await page.close();
});

test('MCP passes on the site’s own tools and words, and a tool call is the page’s answer word for word', async () => {
  const begun = await rpc('/quarry/mcp', {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
  });
  assert.deepEqual(begun.json.result, {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: TOOLS.serverInfo,
    instructions: 'Dig.',
  });
  assert.match(begun.session!, /^[\w-]{22}$/u);
  const head = { 'mcp-session-id': begun.session! };
  assert.equal((await rpc('/quarry/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, head)).status, 202);
  assert.deepEqual((await rpc('/quarry/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, head)).json.result, {
    tools: TOOLS.tools,
  });
  assert.deepEqual((await rpc('/quarry/mcp', { jsonrpc: '2.0', id: 3, method: 'ping' }, head)).json.result, {});
  assert.equal(
    (await rpc('/quarry/mcp', { jsonrpc: '2.0', id: 4, method: 'resources/list' }, head)).json.error.code,
    -32601,
  );
  assert.equal((await fetch(`${relay}/quarry/mcp`)).status, 405);
  assert.equal((await rpc('/orchard/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/list' })).json.error.code, -32603);

  // The connection's own name is only proposed: nothing is there until a page takes it.
  const call = (id: number, tool: string, given: object, path = '/quarry/mcp', headers = head) =>
    rpc(path, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: given } }, headers);
  const none = (await call(6, 'dig', {})).json.result;
  assert.equal(none.isError, false);
  assert.ok(
    none.content[0].text.startsWith(`No page is open for session ${begun.session}.`) &&
      none.content[0].text.includes('call the tool "wait"'),
  );
  const waiting = call(7, 'wait', {});
  const page = await new Page(begun.session!).open();
  page.answers = ({ path, body }) => ({
    status: 200,
    type: 'application/json',
    body: JSON.stringify({ content: [{ type: 'text', text: `${path} ${body}` }], isError: false }),
  });
  assert.equal((await waiting).status, 200);
  assert.deepEqual((await call(8, 'dig', { depth: 2 })).json, {
    jsonrpc: '2.0',
    id: 8,
    result: { content: [{ type: 'text', text: '/tool/dig {"depth":2}' }], isError: false },
  });
  // A session the call names comes before the connection's own, and one in the address needs neither.
  const named = name();
  const other = await new Page(named).open();
  other.answers = () => ({
    status: 200,
    type: 'application/json',
    body: '{"content":[{"type":"text","text":"other"}]}',
  });
  assert.equal(
    (await call(9, 'dig', { session: `${relay}/quarry/s/${named}/skill.md` })).json.result.content[0].text,
    'other',
  );
  assert.equal((await call(10, 'dig', {}, `/quarry/mcp/${named}`, {} as never)).json.result.content[0].text, 'other');
  assert.equal((await call(11, 'dig', { session: 'nonsense' })).json.result.isError, true);
  const many = await rpc(
    '/quarry/mcp',
    [
      { jsonrpc: '2.0', id: 12, method: 'ping' },
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'dig', arguments: {} } },
    ],
    head,
  );
  assert.deepEqual(
    many.json.map((one: { id: number }) => one.id),
    [12, 13],
  );
  await page.close();
  await other.close();
});

test('a client that can show a link itself is asked to', async () => {
  const begun = await rpc('/quarry/mcp', {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: { elicitation: { url: {} } },
      clientInfo: { name: 't', version: '0' },
    },
  });
  assert.match(begun.session!, /^[\w-]{22}\.u$/u);
  const asked = await rpc(
    '/quarry/mcp',
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dig', arguments: {} } },
    { 'mcp-session-id': begun.session! },
  );
  assert.equal(asked.json.error.code, -32042);
  assert.equal(asked.json.error.data.elicitations[0].url, `${site}/#s=${begun.session!.slice(0, 22)}`);
});

test('a page that never answers is given up on inside the limit, and too many requests are refused', async () => {
  const session = name();
  const page = await new Page(session).open();
  page.answers = undefined;
  const began = performance.now();
  const response = await fetch(`${relay}/quarry/s/${session}/silent`);
  assert.equal(response.status, 504);
  assert.ok(performance.now() - began < 26_000);
  page.answers = () => ({ status: 200, type: 'text/plain', body: '' });
  const statuses = new Set<number>();
  for (let at = 0; at < 26; at += 1)
    for (const response of await Promise.all(Array.from({ length: 10 }, () => fetch(`${relay}/quarry/s/${session}/a`))))
      statuses.add(response.status);
  assert.deepEqual([...statuses].sort(), [200, 429]);
  await page.close();
});
