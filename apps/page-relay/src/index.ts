import { type Answer, type Ask, type Env, type Problem, type Screen } from './screen.ts';

export { Limiter, Screen } from './screen.ts';

/**
 * A relay between an agent and an open page of a web site. It matches a request to the page that gave the same
 * session name, passes the request on unread and the page's answer back unread. It knows nothing of what a site
 * holds: the page answers every address under `/<site>/s/<name>/`, and the MCP tools at `/<site>/mcp` are the ones
 * the site publishes. The page is the authority on a session: a name means something only while a page is connected
 * under it, and none is ever listed, guessed or written to a log. Serving another site is one line in SITES.
 */

/** A session's name: 128 random bits. It is the only thing that lets anyone in. */
const NAME = /^[\w-]{22}$/u;
/** The most a request may weigh. */
const LARGEST = 64 * 1024;
const PLAIN = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' };
const JSON_TYPE = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const say = (status: number, text: string): Response => new Response(`${text}\n`, { status, headers: PLAIN });
const newName = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
/** Finds a session's name in what an agent was handed: the name, or a link that carries it. */
const nameIn = (given: unknown): string | undefined =>
  typeof given === 'string'
    ? /(?:^|\/s\/|\/mcp\/|[#&?]s=)([\w-]{22})(?:$|[/?#&.\s])/u.exec(given.trim())?.[1]
    : undefined;

/**
 * One site this relay serves: the origins its pages may connect from. The first is where its links lead and where its
 * published files are read, so it carries the path the site sits at; one written `https://*.example.com` allows every host under that name.
 */
interface Site {
  readonly name: string;
  readonly origins: readonly string[];
}
const siteOf = (env: Env, name: string): Site | undefined => {
  const origins = (JSON.parse(env.SITES) as Record<string, readonly string[] | undefined>)[name];
  return origins === undefined || origins.length === 0 ? undefined : { name, origins };
};
/**
 * Whether an origin is one of a site's. Hosts are compared and schemes are not: behind a proxy that ends TLS, as the
 * local runtime is, a page served over https arrives named as http.
 */
const hostOf = (origin: string): string => origin.replace(/^[a-z]+:\/\//u, '').replace(/\/.*$/u, '');
/** The path a site sits at on its host: `/docs`, or nothing. */
const pathOf = (address: string): string => /^[a-z]+:\/\/[^/]+(.*?)\/?$/u.exec(address)?.[1] ?? '';
const serves = ({ origins }: Site, origin: string): boolean =>
  origins
    .map(hostOf)
    .some((one) => (one.startsWith('*.') ? hostOf(origin).endsWith(one.slice(1)) : one === hostOf(origin)));
/** Where this request reached the relay, and where the site's own pages are: the same place when they share a host. */
function origins(request: Request, site: Site): { readonly relay: string; readonly pages: string } {
  const host = request.headers.get('host') ?? '';
  const here = `${host.startsWith('127.0.0.1') || host.startsWith('localhost') ? 'http' : 'https'}://${host}`;
  return {
    relay: `${here}/${site.name}`,
    pages: serves(site, here) ? `${here}${pathOf(site.origins[0]!)}` : site.origins[0]!,
  };
}

/** All the relay itself ever tells an agent: that no page is open, and what went wrong in between. */
const notOpen = (pages: string, name: string, then: string): string =>
  `No page is open for session ${name}.\nOpen this link on the person's screen: ${pages}/#s=${name}\n${then}\nHow: ${pages}/skill.md`;
const WRONG: Record<Exclude<Problem, 'not_open'>, string> = {
  timed_out: 'The page did not answer in time. It may be in a background tab.',
  too_many: 'Too many requests. Wait a minute.',
};

/** Sessions are kept apart by site as well as by name, so one site's agents never reach another's pages. */
const screenOf = (env: Env, site: Site, name: string): DurableObjectStub<Screen> =>
  env.SCREEN.get(env.SCREEN.idFromName(`${site.name}/${name}`));
const send = (env: Env, site: Site, name: string, ask: Ask): Promise<Answer | Problem> =>
  screenOf(env, site, name).forward(ask, ask.path.endsWith('/wait'));

async function http(request: Request, env: Env, site: Site, name: string, path: string): Promise<Response> {
  // A browser checking a link must not move the scene or change a value.
  if (request.method === 'HEAD') return new Response(null, { headers: PLAIN });
  const { relay, pages } = origins(request, site);
  const query = new URL(request.url).searchParams;
  const browser =
    path.endsWith('.html') || query.get('view') === 'html' || request.headers.get('accept')?.includes('text/html');
  const body = request.method === 'POST' ? await request.text() : '';
  if (body.length > LARGEST) return say(413, 'Too large.');
  const answer = await send(env, site, name, {
    method: request.method,
    base: `${relay}/s/${name}`,
    path,
    query: new URL(request.url).search,
    accept: request.headers.get('accept') ?? '',
    type: request.headers.get('content-type') ?? '',
    body,
  });
  if (answer === 'not_open' && path === '/state' && !browser)
    return Response.json(
      { connected: false, reopen: `${pages}/#s=${name}` },
      { headers: { 'cache-control': 'no-store' } },
    );
  if (answer === 'not_open' && browser) {
    const escape = (address: string): string =>
      address.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
    const reopen = escape(`${pages}/#s=${name}`);
    const resume = escape(`${relay}/s/${name}/guide.html?n=${Date.now().toString(36)}`);
    return new Response(
      `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Reopen Glyph</title><main><h1>No page is open for this Glyph session</h1><p><a href="${reopen}">Reopen this session on the Glyph screen</a>, then <a href="${resume}">resume the live guide</a>.</p></main>`,
      { headers: { ...PLAIN, 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer' } },
    );
  }
  if (answer === 'not_open')
    return say(
      200,
      notOpen(
        pages,
        name,
        `Then open ${relay}/s/${name}/wait?n=${Date.now().toString(36)} — it answers when the page is there, or after 23 seconds.`,
      ),
    );
  if (typeof answer === 'string') return say(answer === 'too_many' ? 429 : 504, WRONG[answer]);
  return new Response(
    answer.base64 === true ? Uint8Array.from(atob(answer.body), (letter) => letter.charCodeAt(0)) : answer.body,
    { status: answer.status, headers: { 'content-type': answer.type, 'cache-control': 'no-store' } },
  );
}

/** What the site publishes for agents: who the server is, what to tell a model, and the tools. Passed on as it is. */
interface Published {
  readonly serverInfo: unknown;
  readonly instructions: unknown;
  readonly tools: unknown;
}
const published = new Map<string, { readonly at: number; readonly is: Published }>();
async function read(site: Site, requestOrigin: string, assets: Fetcher | undefined): Promise<Published> {
  const url = new URL(`${site.origins[0]}/agent/tools.json`);
  const known = published.get(url.href);
  if (known !== undefined && known.at > Date.now() - 5000) return known.is;
  // Only a site's own first origin is ever read, and it may not send the relay elsewhere.
  const tools = new Request(url, {
    headers: { accept: 'application/json' },
    redirect: 'manual',
  });
  const response = await (assets !== undefined && url.origin === requestOrigin ? assets.fetch(tools) : fetch(tools));
  if (response.status !== 200) throw new Error(`The site's tool list could not be read (${response.status}).`);
  const text = await response.text();
  if (text.length > 256 * 1024) throw new Error("The site's tool list is too large.");
  const is = JSON.parse(text) as Published;
  published.set(url.href, { at: Date.now(), is });
  return is;
}

interface Call {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: {
    readonly protocolVersion?: unknown;
    readonly capabilities?: { readonly elicitation?: { readonly url?: unknown } };
    readonly name?: unknown;
    readonly arguments?: { readonly session?: unknown };
  };
}
const failed = (id: unknown, code: number, message: string, data?: unknown): string =>
  JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
const told = (id: unknown, text: string, isError: boolean): string =>
  JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError } });
const refuse = (status: number, code: number, message: string): Response =>
  new Response(failed(null, code, message), { status, headers: JSON_TYPE });

/** The few MCP methods a server of tools needs, written out. Nothing is kept between one request and the next. */
async function mcp(request: Request, env: Env, site: Site, fixed: string | undefined): Promise<Response> {
  const { relay, pages } = origins(request, site);
  if (request.method !== 'POST') return refuse(405, -32000, 'POST only: no stream is kept open.');
  const text = await request.text();
  if (text.length > LARGEST) return refuse(413, -32600, 'Too large.');
  let body: Call | Call[];
  try {
    body = JSON.parse(text) as Call | Call[];
  } catch {
    return refuse(400, -32700, 'The body is not JSON.');
  }
  if (Array.isArray(body) && body.length > 20) return refuse(400, -32600, 'At most 20 at once.');
  // The name a connection was given when it began is only proposed: it is a session once a page takes it from the
  // link and connects. A name the call itself gives comes first.
  const [connection, asks] = (request.headers.get('mcp-session-id') ?? '').split('.');
  const headers = new Headers(JSON_TYPE);
  const readTools = () => read(site, new URL(request.url).origin, env.ASSETS);

  const one = async (call: Call): Promise<string | undefined> => {
    const { id, method, params } = call;
    if (id === undefined || id === null) return undefined;
    try {
      if (method === 'ping') return JSON.stringify({ jsonrpc: '2.0', id, result: {} });
      if (method === 'initialize') {
        const { serverInfo, instructions } = await readTools();
        const wanted = params?.protocolVersion;
        headers.set(
          'mcp-session-id',
          `${newName()}${params?.capabilities?.elicitation?.url === undefined ? '' : '.u'}`,
        );
        return JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOLS.includes(wanted as string) ? wanted : PROTOCOLS[0],
            capabilities: { tools: {} },
            serverInfo,
            instructions,
          },
        });
      }
      if (method === 'tools/list')
        return JSON.stringify({ jsonrpc: '2.0', id, result: { tools: (await readTools()).tools } });
      if (method !== 'tools/call') return failed(id, -32601, 'Method not found.');
      const tool = String(params?.name);
      const given = params?.arguments?.session;
      const name = given === undefined || given === '' ? (fixed ?? nameIn(connection) ?? newName()) : nameIn(given);
      if (name === undefined) return told(id, "That is not a session's name or link: a name has 22 characters.", true);
      const answer = await send(env, site, name, {
        method: 'POST',
        base: `${relay}/s/${name}`,
        path: `/tool/${encodeURIComponent(tool)}`,
        query: '',
        accept: 'application/json',
        type: 'application/json',
        body: JSON.stringify(params?.arguments ?? {}),
      });
      if (answer === 'not_open') {
        // A client that can show the person a link itself is asked to; the words serve every other.
        if (asks === 'u' && tool !== 'wait')
          return failed(id, -32042, 'Open the site joined to this session, then call the tool "wait".', {
            elicitations: [
              {
                mode: 'url',
                elicitationId: name,
                url: `${pages}/#s=${name}`,
                message: 'Open the site so your agent can show you around it on this screen.',
              },
            ],
          });
        return told(id, notOpen(pages, name, `Then call the tool "wait" with session "${name}".`), false);
      }
      if (typeof answer === 'string') return told(id, WRONG[answer], true);
      // The page's answer is the result, word for word.
      return `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":${answer.body}}`;
    } catch (error) {
      return failed(id, -32603, error instanceof Error ? error.message : 'Internal error.');
    }
  };

  if (!Array.isArray(body)) {
    const answer = await one(body);
    return answer === undefined ? new Response(null, { status: 202 }) : new Response(answer, { headers });
  }
  const answers = (await Promise.all(body.map(one))).filter((answer) => answer !== undefined);
  return answers.length === 0
    ? new Response(null, { status: 202 })
    : new Response(`[${answers.join(',')}]`, { headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === '/relay/health') return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
    const [, first = '', rest = ''] = /^\/([\w-]{1,40})(\/.*)?$/u.exec(pathname) ?? [];
    const site = siteOf(env, first);
    if (site === undefined) return say(404, 'Nothing here.');
    // A page on some other site may not speak to this one through a visitor's browser.
    const from = request.headers.get('origin');
    if (from !== null && !serves(site, from)) return say(403, 'This origin may not call the relay.');

    const caller = request.headers.get('cf-connecting-ip') ?? 'local';
    const wait = await env.LIMITER.get(env.LIMITER.idFromName(caller)).take();
    if (wait !== undefined)
      return new Response(`Too many requests. Wait ${wait} seconds.\n`, {
        status: 429,
        headers: { ...PLAIN, 'retry-after': String(wait) },
      });

    if (rest === '/ws') {
      const name = searchParams.get('s') ?? '';
      if (!NAME.test(name)) return say(400, "A session's name has 22 characters.");
      // Only the site's own pages open this socket.
      if (from === null) return say(403, "Only the site's own page may connect.");
      return screenOf(env, site, name).fetch(request);
    }
    const session = /^\/s\/([^/]+)(\/.*)?$/u.exec(rest);
    if (session !== null) {
      if (!['GET', 'HEAD', 'POST'].includes(request.method)) return say(405, 'GET or POST.');
      // An agent that has no session is given a name to propose, in the link that opens a page on it.
      const name = session[1] === 'new' ? newName() : session[1]!;
      if (!NAME.test(name)) return say(404, "A session's name has 22 characters.");
      return http(request, env, site, name, session[1] === 'new' ? '' : (session[2] ?? ''));
    }
    const server = /^\/mcp(?:\/([\w-]{22}))?\/?$/u.exec(rest);
    if (server !== null) return mcp(request, env, site, server[1]);
    return say(404, 'Nothing here.');
  },
} satisfies ExportedHandler<Env>;
