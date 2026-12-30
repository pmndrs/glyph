import { exhibitExample } from '../describe.js';
import { HOME } from '../home.js';
import { STOPS } from '../islands/index.js';
import { focused, FRAMEWORKS, frameworksOf, view } from '../world.js';
import { CODE, first as firstAnswer, FRONT, HTTP, section, sections } from './guide.js';
import { currentState, glance, links, run, where, type Example, type Link, type Out } from './ops.js';
import { keep, session } from './session.js';
import { sessionGuide } from './tools.js';

/**
 * Both ways in to the page: plain addresses under the session's own, and the MCP tools. The relay passes a request
 * on unread, so which addresses there are, what they answer and what they offer next is all decided here.
 */
export interface Ask {
  readonly method: string;
  /** The session's address as the agent wrote it, which the addresses given back are built on. */
  readonly base: string;
  readonly path: string;
  readonly query: string;
  readonly accept: string;
  readonly type: string;
  readonly body: string;
  /** Whether this page is the one that answers; the others on the session only do what changes them. */
  readonly answer: boolean;
}
interface Answer {
  readonly status: number;
  readonly type: string;
  readonly body: string;
  readonly base64?: boolean;
}

const TEXT = 'text/markdown; charset=utf-8';
const WEB_ADDRESS = /(https?:\/\/[^\s<>"`]+)/gu;
// A restored page can start its link counter over without repeating links a browser already fetched.
const linkSalt = crypto.randomUUID().slice(0, 8);
let step = Number.parseInt(linkSalt, 16) % 900_000_000;
const linkNonce = (): string => `${linkSalt}-${step}`;
const said = (body: string, status = 200): Answer => ({ status, type: TEXT, body: `${body}\n` });

const escape = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** Give browser agents real anchors for the same direct-relay actions. */
function webpage(
  base: string,
  text: string,
  {
    status = 200,
    next = [],
    showFramework = true,
    example,
  }: {
    status?: number;
    next?: readonly Link[];
    showFramework?: boolean;
    example?: Example | undefined;
  } = {},
): Answer {
  const actions = next
    .slice(0, 16)
    .map((link) => `<li><a href="${escape(browserAction(address(base, link)))}">${escape(link.say)}</a></li>`);
  const actionsSection =
    actions.length === 0 ? '' : `<section><h2>Live actions</h2><ul>${actions.join('')}</ul></section>`;
  const current = escape(readValues(base));
  const resume = `<nav><a href="${escape(sessionGuide(base))}">Open the session guide</a> · <a href="${current}">Read current values</a></nav>`;
  const content = text.split(WEB_ADDRESS).map((part, index) => {
    if (index % 2 === 0 || !URL.canParse(part)) return escape(part);
    const href = part.startsWith(`${base}/do/`) ? browserAction(part) : part;
    return `<a href="${escape(href)}">${escape(part)}</a>`;
  });
  return {
    status,
    type: 'text/html; charset=utf-8',
    body: `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>Glyph live guide</title><main>${resume}<pre>${content.join('')}</pre>${example === undefined ? '' : exampleSection(base, example)}${showFramework ? frameworkChoices(base) : ''}${actionsSection}</main>`,
  };
}

function exampleSection(base: string, example: Example): string {
  const { place, framework, code, file, settings, note, source, live } = example;
  const title = frameworkTitle(FRAMEWORKS.find(({ id }) => id === framework)!);
  const heading =
    source === 'reference'
      ? 'Reference code shared across boards'
      : source === 'unavailable'
        ? `Example unavailable for ${title}`
        : `${title} ${file === undefined ? 'board source' : 'complete setup'}`;
  const href = address(base, {
    op: 'describe',
    say: '',
    args: { place, framework, detail: file === undefined ? 'code' : 'file' },
  });
  const json = escape(`${href}&view=json`);
  const setup =
    source === 'framework' && file === undefined
      ? `<p><a href="${escape(browserAction(address(base, { op: 'describe', say: '', args: { place, framework, detail: 'file' } })))}">Read the complete ${escape(title)} setup file</a></p>`
      : '';
  const liveLink =
    live === undefined
      ? ''
      : `<p><a href="${escape(new URL(live, location.origin).href)}">Open the live reference</a></p>`;
  return `<section data-glyph-example="${escape(place)}" data-framework="${framework}" data-source="${source}"><h2>${escape(heading)}</h2><p>${escape(note)}</p><h3>Live settings</h3><p>Line numbers refer to the board source.</p><pre data-glyph-settings>${escape(JSON.stringify(settings, null, 2))}</pre><h3>${file === undefined ? 'Board source' : 'Complete file'}</h3><pre><code data-glyph-code>${escape(file ?? code)}</code></pre>${setup}${liveLink}<p><a href="${json}">Source and settings as JSON</a></p></section>`;
}

function browserAction(href: string): string {
  const url = new URL(href);
  url.searchParams.set('view', 'html');
  return url.href;
}

const frameworkTitle = ({ id, title }: (typeof FRAMEWORKS)[number]): string =>
  id === 'react' ? 'React Three Fiber' : title;

function frameworkChoices(base: string): string {
  const place = focused();
  if (place === null || !STOPS.has(place)) return '';
  const available = frameworksOf(place);
  const current = FRAMEWORKS.find(({ id }) => id === view.framework)!;
  const choices = FRAMEWORKS.filter(({ id }) => id !== current.id && available.includes(id)).map((framework) => {
    const href = address(base, { op: 'focus', say: '', args: { place, framework: framework.id } });
    return `<li><a href="${escape(browserAction(href))}">Show ${escape(frameworkTitle(framework))} on the code board</a></li>`;
  });
  return `<section><h2>Code board framework</h2><p>Showing ${escape(frameworkTitle(current))}.</p><ul>${choices.join('')}</ul></section>`;
}

/** The names in an address or a tool call, and the operations they stand for. */
const NAMES: Record<string, { readonly op: string; readonly changes: boolean }> = {
  look: { op: 'look', changes: false },
  describe: { op: 'describe', changes: false },
  screenshot: { op: 'screenshot', changes: false },
  find: { op: 'find', changes: false },
  read: { op: 'read', changes: false },
  focus: { op: 'focus', changes: true },
  set: { op: 'set_params', changes: true },
  set_params: { op: 'set_params', changes: true },
  write: { op: 'write_code', changes: true },
  write_code: { op: 'write_code', changes: true },
  steps: { op: 'steps', changes: true },
  run_steps: { op: 'steps', changes: true },
};
const SHORT: Record<string, string> = { set_params: 'set', write_code: 'write' };
/** Parts of an address that are not one of an exhibit's own values. */
const OWN = new Set(['place', 'detail', 'framework', 'code', 'reset', 'q', 'name', 'topic']);

/** The address that does one thing. An exhibit's values go in by their own names, which keeps it short. */
function address(base: string, { op, args }: Link): string {
  const query = new URLSearchParams({ n: linkNonce() });
  for (const [name, value] of Object.entries(args)) {
    if (name === 'values' && typeof value === 'object' && value !== null)
      for (const [key, one] of Object.entries(value)) query.set(key, String(one));
    else if (name === 'code' && value === null) query.set('reset', '1');
    else if (value !== undefined) query.set(name, String(value));
  }
  const tail = query.toString().replaceAll('%2F', '/');
  return `${base}/do/${step}/${SHORT[op] ?? op}${tail === '' ? '' : `?${tail}`}`;
}
const readValues = (base: string): string => `${base}/do/${step}/look.html`;
/** An operation's arguments, read back out of an address. */
function given(query: URLSearchParams): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const values: Record<string, unknown> = {};
  const params = STOPS.get((query.get('place') ?? '').replaceAll(/^\/+|\/+$/gu, ''))?.exhibit.params ?? [];
  for (const [name, value] of query) {
    if (name === 'n' || name === 'view' || name === 'rev' || name.startsWith('utm_')) continue;
    if (name === 'reset') args['code'] = null;
    else if (OWN.has(name)) args[name] = value;
    else {
      const numeric = params.find((param) => param.name === name)?.options === undefined;
      values[name] = numeric && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
    }
  }
  if (Object.keys(values).length > 0) args['values'] = values;
  return args;
}
const listed = (base: string, next: readonly Link[]): string =>
  next.length === 0
    ? ''
    : `\n\nopen next:\n${next
        .slice(0, 16)
        .map((link) => `- ${link.say}: ${address(base, link)}`)
        .join('\n')}`;

/** An agent has really called: the page stops offering the way in, and remembers where it was left. */
const listeners = new Set<() => void>();
export const onUsed = (heard: () => void): void => void listeners.add(heard);
function used(changed: boolean): void {
  const first = !session.used;
  session.used = true;
  if (changed) session.at = where();
  keep();
  if (first) for (const heard of listeners) heard();
}

/** The guide, whole or one topic of it, written for the door it is asked through. */
function guide(base: string, topic: unknown, door: 'mcp' | 'http' | 'browser', showCurrent = true): Out {
  const at = (place: string): string =>
    door === 'mcp' ? place : address(base, { say: '', op: 'focus', args: { place } });
  const more = (name: string): string => address(base, { say: '', op: 'guide', args: { topic: name } });
  const asked = typeof topic === 'string' ? topic.trim().toLowerCase() : '';
  if (asked === '') {
    const instructions = firstAnswer(door, at, more);
    if (!showCurrent) return { ok: true, text: instructions };
    const current = `## Now\n\n${glance()}`;
    return { ok: true, text: door === 'browser' ? `${current}\n\n${instructions}` : `${instructions}\n\n${current}` };
  }
  if (asked === 'code') return { ok: true, text: CODE };
  if (asked === 'http')
    return {
      ok: true,
      text: HTTP.replaceAll('{base}', base).replaceAll('{mcp}', base.replace(/\/s\/[\w-]+$/u, '/mcp')),
    };
  const found = sections().find(({ slug, title }) => slug === asked || title.toLowerCase() === asked);
  if (found === undefined)
    return {
      ok: false,
      text: `error: unknown_topic — there is no topic "${asked.slice(0, 40)}".\nnext: topics are ${sections()
        .map(({ slug }) => slug)
        .join(', ')}, code${door !== 'mcp' ? ', http' : ''}.`,
    };
  return { ok: true, text: section(found, at) };
}

async function tool(name: string, body: string, answers: boolean): Promise<Answer> {
  const json = (out: Out): Answer => ({
    status: 200,
    type: 'application/json',
    body: JSON.stringify({
      content: [
        ...(out.image === undefined ? [] : [{ type: 'image', data: out.image, mimeType: 'image/jpeg' }]),
        ...(out.text === '' ? [] : [{ type: 'text', text: out.text.slice(0, 20_000) }]),
      ],
      ...(out.example === undefined ? {} : { structuredContent: { example: out.example } }),
      isError: !out.ok,
    }),
  });
  let args: unknown;
  try {
    args = JSON.parse(body === '' ? '{}' : body);
  } catch {
    return json({ ok: false, text: 'error: bad_value — the arguments are not JSON.\nnext: call again.' });
  }
  if (name === 'get_guide') {
    if (answers) used(false);
    return json(guide('', (args as { topic?: unknown } | null)?.topic, 'mcp'));
  }
  const first = name === 'wait';
  const todo = first ? NAMES['look']! : NAMES[name];
  if (todo === undefined || name === 'set' || name === 'write' || name === 'steps')
    return json({
      ok: false,
      text: `error: unknown_tool — there is no tool "${name.slice(0, 40)}".\nnext: list the tools.`,
    });
  if (!answers && !todo.changes) return json({ ok: true, text: '' });
  const out = await run(todo.op, args);
  used(todo.changes);
  if (!first || !out.ok) return json(out);
  return json({
    ...out,
    text: `the page is open · session ${session.id}\n\n${out.text}`,
  });
}

function hasBrowserView(ask: Ask, path: string, query: URLSearchParams): boolean {
  if (path.endsWith('.html') || query.get('view') === 'html') return true;
  return ask.method === 'GET' && path !== '' && ask.accept.includes('text/html');
}

/** Answers one request that came through the relay. */
export async function answer(ask: Ask): Promise<Answer> {
  const path = ask.path.replace(/\/+$/u, '');
  step += 1;
  const called = /^\/tool\/([\w-]{1,40})$/u.exec(path);
  if (called !== null) return tool(called[1]!, ask.body, ask.answer);

  const query = new URLSearchParams(ask.query);
  const skill = path === '/skill.md';
  const html = hasBrowserView(ask, path, query);
  const guideDoor = html ? 'browser' : 'http';
  const reply = (text: string, status = 200, next: readonly Link[] = [], example?: Example): Answer =>
    html
      ? webpage(ask.base, text, { status, next, showFramework: !skill, example })
      : said(`${text}${listed(ask.base, next)}\n\n[Read current values](${readValues(ask.base)})`, status);
  if (path === '/state' && ask.method === 'GET') {
    const state = currentState();
    const text = JSON.stringify(state, null, 2);
    if (html) return webpage(ask.base, text, { next: links(state.place), example: exhibitExample(state.place) });
    return {
      status: 200,
      type: 'application/json; charset=utf-8',
      body: JSON.stringify({ ...state, readAgain: readValues(ask.base) }, null, 2),
    };
  }
  if (path === '' || path === '/skill.md' || path === '/guide.html') {
    // Reading this changes nothing and tells the agent nothing it is held to: previews and scanners read it too.
    const pages = `${location.origin}${HOME}`;
    if (path === '' && ask.accept.includes('text/html'))
      return {
        status: 200,
        type: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Glyph</title><meta http-equiv="refresh" content="0;url=${pages}/agent/open.html#s=${session.id}"><a href="${pages}/agent/open.html#s=${session.id}">Hand this page to your agent</a>`,
      };
    const entry = skill
      ? FRONT + (html ? '' : `\n[Open the live Glyph controls](${ask.base}/guide.html?n=${linkNonce()})\n\n`)
      : '';
    const live = !skill;
    return reply(`${entry}${guide(ask.base, undefined, guideDoor, live).text}`, 200, live ? links(focused()) : []);
  }

  const parts = /^(?:\/do\/(\d{1,9}))?\/([a-z_]+)(?:\.html)?$/u.exec(path);
  const name = parts?.[2] ?? '';
  const todo = name === 'wait' ? NAMES['look'] : parts?.[1] === undefined ? undefined : NAMES[name];
  if (name === 'guide' && parts?.[1] !== undefined) {
    const out = guide(ask.base, query.get('topic'), guideDoor);
    if (ask.answer) used(false);
    return reply(out.text, out.ok ? 200 : 404);
  }
  if (todo === undefined)
    return reply(`error: not_found — there is nothing at this address.\nnext: read ${ask.base}/skill.md`, 404);
  if (!ask.answer && !todo.changes) return said('');
  let args = given(query);
  const op = todo.op;
  if (ask.method === 'POST') {
    if (ask.body.length > 64 * 1024) return said('error: too_large — that is too much to send.', 413);
    try {
      const body = JSON.parse(ask.body === '' ? '{}' : ask.body) as unknown;
      if (typeof body === 'object' && body !== null) args = { ...args, ...(body as Record<string, unknown>) };
    } catch {
      return said('error: bad_value — the body is not JSON.\nnext: send JSON, or use a GET address.', 400);
    }
  }
  const out = await run(op, args, { waitForPresentation: !html });
  used(todo.changes);
  return actionReply(out, reply, name, {
    html,
    changes: todo.changes,
    json: name === 'describe' && query.get('view') === 'json',
  });
}

function actionReply(
  out: Out,
  reply: (text: string, status?: number, next?: readonly Link[], example?: Example) => Answer,
  name: string,
  { html, changes, json }: { html: boolean; changes: boolean; json: boolean },
): Answer {
  if (json)
    return {
      status: out.ok ? 200 : 400,
      type: 'application/json; charset=utf-8',
      body: JSON.stringify(out.example === undefined ? { text: out.text } : { example: out.example }),
    };
  const example =
    out.example ?? (html && out.ok && (name === 'look' || changes) ? exhibitExample(out.about ?? null) : undefined);
  if (html && name === 'look' && out.ok)
    return reply(JSON.stringify(currentState(), null, 2), 200, links(out.about ?? null), example);
  if (out.ok && out.image !== undefined && name === 'screenshot')
    return { status: 200, type: 'image/jpeg', body: out.image, base64: true };
  const text =
    html && out.example !== undefined
      ? `${out.visitor === undefined ? '' : `${out.visitor}\n`}Exact source for ${out.example.place}`
      : `${name === 'wait' ? 'the page is open\n' : ''}${out.text}`;
  return reply(text, 200, out.next ?? links(out.about ?? null), example);
}
