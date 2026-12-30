import assert from 'node:assert/strict';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import jsQR from 'jsqr';
import { chromium, type Page } from 'playwright';

import { own } from './own.mts';

// node scripts/e2e.mts [address]   One real browser, plain GET requests and the official MCP client, through the
// address given. An agent with no session is handed a link, the page opens on it, and the agent drives the page by
// following the addresses in each answer; an agent with a session from a prompt connects at once over MCP.
// `own` (or `own-built` to reuse the last build) serves a build of its own, where nobody else's saving reloads pages.
const mine0 = process.argv[2]?.startsWith('own') === true ? await own(process.argv[2] === 'own') : undefined;
const base = (mine0?.base ?? process.argv[2] ?? 'http://127.0.0.1:4860/docs').replace(/\/$/u, '');
const relay = `${new URL(base).origin}/glyph`;
/** Sizes of what an agent is sent, in tokens at four characters each. */
const sizes: Record<string, number> = {};
const weigh = (name: string, text: string): string => ((sizes[name] = Math.round(text.length / 4)), text);
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
});
let failed = 0;
const step = async (name: string, check: () => Promise<string | void>): Promise<void> => {
  const began = performance.now();
  try {
    const note = await check();
    console.log(`ok    ${name}  ${(performance.now() - began).toFixed(0)} ms${note ? `  ${note}` : ''}`);
  } catch (error) {
    failed += 1;
    console.log(
      `FAIL  ${name}\n      ${String(error instanceof Error ? error.message : error).replaceAll('\n', '\n      ')}`,
    );
  }
};
/** A plain GET, as an agent that can only open addresses makes it. */
const get = async (address: string): Promise<string> => {
  const response = await fetch(address, { signal: AbortSignal.timeout(40_000) });
  assert.equal(response.headers.get('cache-control'), 'no-store', `${address} may be cached`);
  return response.text();
};
/** The address an answer offers for something, found by what it says of it. */
const offered = (answer: string, say: RegExp): string => {
  const line = answer.split('\n').find((one) => one.startsWith('- ') && say.test(one));
  assert.ok(line, `no address for ${say} in:\n${answer}`);
  const address = line.slice(line.indexOf(': http') + 2);
  assert.ok(address.length <= 250, `an address of ${address.length} characters: ${address}`);
  return address;
};
const open = async (address: string): Promise<Page> => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  const page = await context.newPage();
  await page.goto(address, { waitUntil: 'commit' });
  await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 90_000 });
  return page;
};
const told = (
  page: Page,
  id: string,
): Promise<{
  rev: number;
  code: string;
  edited: boolean;
  framework: string;
  params: { name: string; value: number }[];
}> => page.evaluate(`window.glyphSite.describe(${JSON.stringify(id)})`) as never;
const place = (page: Page): Promise<string | null> =>
  page.evaluate(`window.glyphSite.describe().focus`) as Promise<string | null>;
interface Example {
  readonly place: string;
  readonly framework: string;
  readonly source: string;
  readonly code: string;
  readonly file?: string;
  readonly settings: readonly {
    readonly name: string;
    readonly value: number | string;
    readonly lines: readonly number[];
  }[];
}
interface Result {
  text: string;
  example?: Example;
  isError: boolean;
  image: number;
}
const agent = async (address: string, capabilities: object = {}): Promise<Client> => {
  const client = new Client({ name: 'glyph-e2e', version: '0.0.0' }, { capabilities });
  await client.connect(new StreamableHTTPClientTransport(new URL(address)));
  return client;
};
const call = async (client: Client, name: string, given: Record<string, unknown> = {}): Promise<Result> => {
  const result = (await client.callTool({ name, arguments: given })) as {
    content: { type: string; text?: string; data?: string }[];
    structuredContent?: { example?: Example };
    isError?: boolean;
  };
  return {
    ...(result.structuredContent?.example === undefined ? {} : { example: result.structuredContent.example }),
    text: result.content.map((part) => part.text ?? '').join(''),
    isError: result.isError === true,
    image: result.content.find((part) => part.type === 'image')?.data?.length ?? 0,
  };
};

try {
  await step('what an agent can read with no page open is served', async () => {
    for (const [path, has] of [
      ['/skill.md', '/glyph/s/new'],
      ['/llms.txt', '/agent/type/tracking.md'],
      ['/agent/type/tracking.md', 'github'],
      ['/agent/find.json', 'type/tracking'],
      ['/agent/open.html', 'claude.ai/new?q='],
    ] as const) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200, path);
      assert.ok((await response.text()).includes(has), `${path} lacks ${has}`);
    }
    const tools = (await (await fetch(`${base}/agent/tools.json`)).json()) as { tools: { name: string }[] };
    return tools.tools.map(({ name }) => name).join(' ');
  });

  // ---- An agent with nothing but GET, and no page open.
  let first: Page | undefined;
  let session = '';
  let answer = '';
  await step('GET only, no session: the answer is a link to open and an address to wait at, at once', async () => {
    const began = performance.now();
    answer = await get(`${relay}/s/new`);
    assert.ok(performance.now() - began < 3000, 'it was held');
    session = /#s=([\w-]{22})/u.exec(answer)![1]!;
    assert.match(answer, /No page is open/u);
    assert.match(await get(`${relay}/s/${session}/do/1/look`), /No page is open/u);
    assert.equal((await fetch(`${relay}/s/short/do/1/look`)).status, 404);
  });
  await step('the wait answers when the page opens on the link, and the link leaves the address bar', async () => {
    const link = /(http\S+#s=[\w-]{22})/u.exec(answer)![1]!;
    const waiting = get(/(http\S+\/wait\?n=\w+)/u.exec(answer)![1]!);
    first = await open(link);
    answer = await waiting;
    assert.match(answer, /^the page is open\nat ""/u);
    assert.equal(new URL(first.url()).hash, '');
    assert.equal(await first.locator('#relay').count(), 0, 'the way in is still offered after an agent called');
  });
  await step('following the addresses: to an island, to an exhibit, a value set', async () => {
    answer = await get(offered(answer, /list the island Type\b/u));
    assert.match(answer, /^at type —/u);
    answer = await get(offered(answer, /go to Tracking /u));
    assert.match(answer, /^at type\/tracking —/u);
    const set = offered(answer, /set tracking to /u);
    const value = Number(new URL(set).searchParams.get('tracking'));
    answer = await get(set);
    assert.match(answer, /^ok · type\/tracking\nchanged: tracking 0 → /u);
    assert.equal((await told(first!, 'type/tracking')).params[0]!.value, value);
    assert.equal(await place(first!), 'type/tracking');
    const again = await get(set);
    assert.match(again, /nothing changed: the values were already so/u);
    assert.equal((await told(first!, 'type/tracking')).rev, 1);
    return `tracking ${value}`;
  });
  await step('reading the live scene shows values changed by hand before the next edit', async () => {
    await first!.evaluate(`window.glyphSite.set('type/tracking', { tracking: 0.33 })`);
    answer = await get(`${relay}/s/${session}/do/100/look`);
    assert.match(answer, /^visitor: changed type\/tracking: tracking .* → 0\.33\n/u);
    assert.equal((await told(first!, 'type/tracking')).params[0]!.value, 0.33);
  });
  await step('code is read, written in the address, refused with its line when wrong, and put back', async () => {
    const read = await get(offered(answer, /read the exact code/u));
    assert.match(read, /```tsx\n[\s\S]*AVATAR/u);
    const { code, rev } = await told(first!, 'type/tracking');
    const write = (text: string, at: number): string =>
      `${relay}/s/${session}/do/${at}/write?place=type/tracking&rev=${rev}&code=${encodeURIComponent(text)}`;
    const wrong = await get(write(`${code}\nnowhere();`, 901));
    assert.match(wrong, /^error: code_error — line \d+, column \d+: nowhere is not defined/u);
    assert.equal((await told(first!, 'type/tracking')).edited, false);
    const now = await told(first!, 'type/tracking');
    const right = await get(
      `${relay}/s/${session}/do/902/write?place=type/tracking&rev=${now.rev}&code=${encodeURIComponent(code.replace('AVATAR', 'RELAY'))}`,
    );
    assert.match(right, /the board runs your \d+ lines/u);
    const back = await get(offered(right, /put the exhibit's own code back/u));
    assert.match(back, /the exhibit’s own code is back/u);
    assert.equal((await told(first!, 'type/tracking')).edited, false);
  });
  await step('a picture is a JPEG, and the boards turn to another library', async () => {
    const picture = await fetch(`${relay}/s/${session}/do/903/screenshot`);
    assert.equal(picture.headers.get('content-type'), 'image/jpeg');
    const bytes = new Uint8Array(await picture.arrayBuffer());
    assert.ok(bytes.length > 2000 && bytes[0] === 0xff && bytes[1] === 0xd8, `${bytes.length} bytes`);
    answer = await get(`${relay}/s/${session}/do/904/look`);
    await get(`${relay}/s/${session}/do/909/focus?place=type/tracking&framework=react`);
    assert.equal((await told(first!, 'type/tracking')).framework, 'react');
    return `${bytes.length} bytes`;
  });
  await step('a second page on the session is put where the first is, and both follow', async () => {
    const second = await open(`${base}/#s=${session}`);
    const put = `(() => { const now = window.glyphSite?.describe('type/tracking'); return window.glyphSite?.describe().focus === 'type/tracking' && now.params[0].value === 0.33 && now.framework === 'react'; })()`;
    await second.waitForFunction(put, undefined, { timeout: 20_000 }).catch(async (error: unknown) => {
      console.log('first ', await first!.evaluate(`sessionStorage.getItem('glyph.agent')`), first!.url());
      console.log('second', await second.evaluate(`sessionStorage.getItem('glyph.agent')`), second.url());
      throw error;
    });
    assert.equal((await told(second, 'type/tracking')).params[0]!.value, 0.33);
    assert.equal((await told(second, 'type/tracking')).framework, 'react');
    assert.equal(await second.locator('#relay').count(), 0);
    await get(`${relay}/s/${session}/do/905/focus?place=paragraph`);
    await second.waitForFunction(`window.glyphSite?.describe().focus === 'paragraph'`, undefined, { timeout: 20_000 });
    await first!.waitForFunction(`window.glyphSite?.describe().focus === 'paragraph'`, undefined, { timeout: 20_000 });
    await second.context().close();
  });
  await step('a reload lands where the agent left the page, and the agent goes on', async () => {
    await get(`${relay}/s/${session}/do/906/focus?place=type/tracking`);
    await first!.goto(`${base}/`, { waitUntil: 'commit' });
    await first!.waitForSelector('html[data-ready]', { state: 'attached', timeout: 90_000 });
    await first!.waitForFunction(
      `window.glyphSite?.describe().focus === 'type/tracking' && window.glyphSite.describe('type/tracking').params[0].value === 0.33`,
      undefined,
      { timeout: 20_000 },
    );
    assert.equal(await first!.locator('#relay').count(), 0);
    assert.match(await get(`${relay}/s/${session}/do/907/look`), /^at type\/tracking/u);
  });
  await step('with the page closed the answer is the link again, soon', async () => {
    await first!.context().close();
    const began = performance.now();
    assert.match(await get(`${relay}/s/${session}/do/908/look`), /No page is open/u);
    assert.ok(performance.now() - began < 14_000, 'it was held longer than a reload is waited for');
  });

  await step('a fresh browser restores the durable scene before a waiting request can run', async () => {
    const before = await open(`${base}/`);
    const at = `${relay}/s/${/#s=([\w-]{22})$/u.exec((await before.getAttribute('#relay .phone-link', 'href'))!)![1]!}`;
    const join = `${base}/#s=${at.split('/').at(-1)!}`;
    const id = 'type/tracking';
    let prior: string;
    try {
      await get(`${at}/do/1/focus?place=${id}`);
      const code = (await told(before, id)).code.replace('AVATAR', 'DURABLE');
      assert.match(await get(`${at}/do/2/write?place=${id}&code=${encodeURIComponent(code)}`), /the board runs/u);
      const reached = await get(`${at}/do/3/set?place=${id}&tracking=0.25`);
      prior = offered(reached, /set tracking to /u);
      assert.match(await get(`${at}/do/4/set?place=${id}&tracking=0.55`), /tracking 0.25 → 0.55/u);
      await get(`${at}/do/5/focus?place=${id}&framework=react`);
    } finally {
      await before.context().close();
    }
    const pending = get(`${at}/wait?n=reconnect`);
    const after = await open(join);
    try {
      assert.match(await pending, /^the page is open\nat type\/tracking/u);
      assert.equal(await place(after), id);
      const restored = await told(after, id);
      assert.equal(restored.params[0]!.value, 0.55);
      assert.equal(restored.framework, 'react');
      assert.match(await get(`${at}/do/6/describe?place=${id}&framework=three&detail=code`), /DURABLE/u);
      const older = new URL(prior);
      older.searchParams.set('rev', '0');
      assert.match(await get(older.href), /changed: tracking 0.55 →/u);
      assert.equal((await told(after, id)).framework, 'react');
    } finally {
      await after.context().close();
    }
  });

  // ---- A page of its own, and an agent handed its session in a prompt.
  let page: Page | undefined;
  let mine = '';
  let prompt = '';
  await step('a page offers the way in: a QR code that reads back, links that carry the prompt', async () => {
    page = await open(`${base}/`);
    const href = (await page.getAttribute('#relay .phone-link', 'href'))!;
    mine = /#s=([\w-]{22})$/u.exec(href)![1]!;
    const frame = await page.evaluate(async () => {
      const image = new Image();
      image.src = await (window as Window & { glyphSite: { still(): Promise<string> } }).glyphSite.still();
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return {
        width: canvas.width,
        height: canvas.height,
        pixels: Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data),
      };
    });
    assert.equal(jsQR(Uint8ClampedArray.from(frame.pixels), frame.width, frame.height)?.data, href);
    const links = await page
      .locator('#relay .ways a')
      .evaluateAll((all) => all.map((one) => (one as HTMLAnchorElement).href));
    assert.ok(links[0]!.startsWith('https://claude.ai/new?q=') && links[1]!.startsWith('https://chatgpt.com/?prompt='));
    prompt = decodeURIComponent(links[0]!.split('?q=')[1]!);
    assert.deepEqual(prompt.match(/https?:\/\/\S+/gu), [`${relay}/s/${mine}/skill.md?view=html`]);
    assert.match(prompt, /Tell me when you’ve read the guide and wait for my question/u);
    assert.match(prompt, /Use the live response to confirm what changed/u);
    assert.ok(!links[0]!.includes('+'));
    await page.click('#relay .ways button >> nth=1');
    assert.equal(await page.evaluate('navigator.clipboard.readText()'), prompt);
    await page.click('#relay .ways button >> nth=0');
    assert.equal(await page.evaluate('navigator.clipboard.readText()'), `opencode run '${prompt}'`);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#relay')!).opacity === '1');
    return `${prompt.length} characters of prompt, QR decoded from the scene`;
  });
  await step('reading the session address changes nothing and leaves the way in up', async () => {
    const skill = await get(`${relay}/s/${mine}/skill.md`);
    assert.match(
      skill,
      /^---\nname: glyph-site-guide\ndescription: Use this when [\s\S]*\[Read current values\]\(https?:\/\//u,
    );
    const person = await fetch(`${relay}/s/${mine}`, { headers: { accept: 'text/html' } });
    assert.match(await person.text(), /agent\/open\.html#s=/u);
    assert.equal(await page!.locator('#relay .phone-link').count(), 1);
    assert.equal(await place(page!), null);
    const type = /- (http\S+\/focus\?\S+) — Type: /u.exec(skill)![1]!;
    assert.equal(new URL(type).searchParams.get('place'), 'type');
    assert.ok(type.length <= 250);
    const topic = /writing code on a board (http\S+topic=code\S*)/u.exec(skill)![1]!;
    assert.match(skill, /\[Open the live Glyph controls\]\(https?:\/\/[^)]+\/guide\.html\?n=/u);
    assert.doesNotMatch(skill, /## Now/u);
    const base = topic.slice(0, topic.indexOf('/do/'));
    assert.match(
      weigh('a section (HTTP)', await get(`${base}/do/801/guide?topic=type`)),
      /^Type: [\s\S]*- http\S+place=type\/tracking — Tracking: /u,
    );
    assert.match(weigh('topic code', await get(topic)), /Writing code on a board/u);
    assert.match(weigh('topic http', await get(`${base}/do/802/guide?topic=http`)), /\/do\/1\/look/u);
    assert.match(
      await (await fetch(`${base}/do/803/guide?topic=nope`)).text(),
      /unknown_topic[\s\S]*topics are type, paragraph/u,
    );
    weigh('first answer over HTTP (the session skill.md)', skill);
  });
  const client = await agent(`${relay}/mcp`);
  await step('MCP with the session from the prompt connects at once, and the way in goes', async () => {
    const tools = await client.listTools();
    assert.ok(client.getInstructions()!.startsWith('Drives the Glyph documentation site'));
    assert.equal(tools.tools[0]!.name, 'get_guide');
    const connected = await call(client, 'get_guide', { session: `${relay}/s/${mine}/skill.md` });
    assert.match(connected.text, /^# Glyph site guide\n[\s\S]*\n- type — Type: [\s\S]*## Now\n\nat ""/u);
    weigh('first answer over MCP (get_guide)', connected.text);
    weigh('a section (MCP)', (await call(client, 'get_guide', { session: mine, topic: 'type' })).text);
    assert.equal(await page!.locator('#relay').count(), 0);
    return `${tools.tools.length} tools`;
  });
  await step('MCP tools drive the page: focus, read, set, write, error, steps, picture, file', async () => {
    const s = { session: mine };
    assert.match((await call(client, 'focus', { ...s, place: 'type/tracking' })).text, /^at type\/tracking/u);
    assert.match(
      (await call(client, 'set_params', { ...s, place: 'type/tracking', values: { tracking: 0.5 } })).text,
      /tracking 0 → 0\.5/u,
    );
    await page!.evaluate(`window.glyphSite.set('type/tracking', { tracking: 0.1 })`);
    const current = await call(client, 'look', s);
    assert.match(current.text, /visitor: changed type\/tracking: tracking 0\.5 → 0\.1/u);
    const updated = await call(client, 'set_params', { ...s, place: 'type/tracking', values: { tracking: 0.9 } });
    assert.match(updated.text, /changed: tracking 0\.1 → 0\.9/u);
    const { code } = await told(page!, 'type/tracking');
    const wrong = await call(client, 'write_code', { ...s, place: 'type/tracking', code: `${code}\nnowhere();` });
    assert.ok(wrong.isError && /code_error — line \d+/u.test(wrong.text), wrong.text);
    assert.match(
      (await call(client, 'write_code', { ...s, place: 'type/tracking', code: code.replace('AVATAR', 'RELAY') })).text,
      /the board runs/u,
    );
    const steps = await call(client, 'run_steps', {
      ...s,
      steps: [
        { tool: 'focus', place: 'type' },
        { tool: 'focus', place: 'nowhere' },
        { tool: 'focus', place: 'flow' },
      ],
    });
    assert.ok(steps.isError && /stopped at step 2 of 3/u.test(steps.text));
    const picture = await call(client, 'screenshot', s);
    assert.ok(picture.image > 2000);
    const exampleFile = await call(client, 'describe', {
      ...s,
      place: 'type/tracking',
      detail: 'file',
      framework: 'react',
    });
    assert.match(exampleFile.text, /a whole file for react/u);
    assert.equal(exampleFile.example?.framework, 'react');
    assert.match(exampleFile.example?.file ?? '', /<Canvas/u);
    assert.match(exampleFile.example?.code ?? '', /style=\{\{ fontSize: 3\.6, letterSpacing: 0\.90 \}\}/u);
    const found = await call(client, 'find', { ...s, q: 'How do I add letter spacing?' });
    assert.match(found.text, /^place type\/tracking — Tracking/u);
    const guide = await call(client, 'describe', { ...s, place: 'type/tracking', detail: 'guide' });
    assert.match(guide.text, /read on \(GitHub\):[\s\S]*github/u);
    const entry = await call(client, 'read', { ...s, name: '#TextStyle.letterSpacing' });
    assert.match(entry.text, /^#TextStyle\.letterSpacing · /u);
    assert.match((await call(client, 'read', { ...s, name: 'Text' })).text, /#Text · /u);
    const none = await call(client, 'nothing', s);
    assert.ok(none.isError && /unknown_tool/u.test(none.text));
  });
  await step('MCP with the session in the address needs no argument', async () => {
    const fixed = await agent(`${relay}/mcp/${mine}`);
    assert.match((await call(fixed, 'look')).text, /^at type/u);
    await fixed.close();
  });
  await page?.context().close();

  // ---- MCP with no session and no page.
  await step(
    'plain MCP, no page: a link, the page opens on it, wait answers, and later calls need no session',
    async () => {
      const plain = await agent(`${relay}/mcp`);
      const began = performance.now();
      const before = await call(plain, 'get_guide');
      assert.ok(!before.isError && performance.now() - began < 3000);
      const link = /(http\S+#s=[\w-]{22})/u.exec(before.text)![1]!;
      const waiting = call(plain, 'wait');
      const opened = await open(link);
      assert.match((await waiting).text, /^the page is open · session [\w-]{22}\n\nat ""/u);
      assert.match((await call(plain, 'focus', { place: 'shapes' })).text, /^at shapes/u);
      assert.equal(await place(opened), 'shapes');
      await opened.context().close();
      await plain.close();
    },
  );
  await step('a client that can show a link itself is asked to', async () => {
    const asking = await agent(`${relay}/mcp`, { elicitation: { url: {} } });
    const error = (await asking.callTool({ name: 'get_guide', arguments: {} }).catch((thrown: unknown) => thrown)) as {
      code?: number;
      data?: { elicitations: { url: string }[] };
    };
    assert.equal(error.code, -32042);
    assert.match(error.data!.elicitations[0]!.url, /#s=[\w-]{22}$/u);
    await asking.close();
  });
  await client.close();

  await step('browser agents get HTML anchors that carry the live actions forward', async () => {
    const tour = await open(`${base}/`);
    try {
      const id = /#s=([\w-]{22})$/u.exec((await tour.getAttribute('#relay .phone-link', 'href'))!)![1]!;
      const openLinks = async (url: string, expected?: RegExp): Promise<string[]> => {
        const response = await fetch(url, { signal: AbortSignal.timeout(40_000) });
        assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const page = await tour.evaluate(
          (html) => {
            const document = new DOMParser().parseFromString(html, 'text/html');
            return {
              text: document.body.textContent ?? '',
              anchors: Array.from(document.querySelectorAll('a'), (anchor) => anchor.href),
            };
          },
          await response.text(),
        );
        if (expected !== undefined) assert.match(page.text, expected);
        if (new URL(url).pathname.endsWith('/skill.md')) {
          assert.doesNotMatch(page.text, /## Now|params: tracking=|Code board framework/u);
        }
        return page.anchors;
      };
      const action = (all: string[], op: string, dest: string) => {
        const match = all.find((one) => {
          const url = new URL(one);
          return url.pathname.endsWith(`/${op}`) && url.searchParams.get('place') === dest;
        });
        assert.ok(match, `${op} link for ${dest}`);
        assert.equal(new URL(match).searchParams.get('view'), 'html');
        return match;
      };
      const skillUrl = `${relay}/s/${id}/skill.md?view=html`;
      const skill = await openLinks(skillUrl);
      const readLinks = skill.filter((href) => new URL(href).pathname.includes('/look'));
      assert.equal(readLinks.length, 1, 'the browser skill offers exactly one state link');
      assert.match(new URL(readLinks[0]!).pathname, /\/look\.html$/u);
      assert.equal(new URL(readLinks[0]!).search, '');
      const type = await openLinks(action(skill, 'focus', 'type'));
      const focused = await openLinks(action(type, 'focus', 'type/tracking'));
      assert.ok(focused.includes(skillUrl), 'live action responses point back to the original skill URL');
      await openLinks(skillUrl);
      const react = focused.find((href) => new URL(href).searchParams.get('framework') === 'react');
      assert.ok(react, 'the current exhibit offers a React switch');
      assert.equal(new URL(react).searchParams.get('view'), 'html');
      const switchedLinks = await openLinks(react);
      const switched = await told(tour, 'type/tracking');
      assert.equal(switched.framework, 'react');
      assert.match(switched.code, /<Text\b/u);
      await tour.evaluate(`window.glyphSite.set('type/tracking', { tracking: 0.35 })`);
      const currentValues = switchedLinks.find((href) => new URL(href).pathname.endsWith('/look.html'));
      assert.ok(currentValues, 'each response offers a new link for the current values');
      assert.equal(new URL(currentValues).search, '');
      const current = await openLinks(currentValues, /"tracking": 0\.35/u);
      const exactCode = current.find((href) => new URL(href).searchParams.get('view') === 'json')!;
      const result = await fetch(exactCode);
      assert.equal(result.headers.get('content-type'), 'application/json; charset=utf-8');
      const { example } = (await result.json()) as { example: Example };
      assert.equal(example.framework, 'react');
      assert.equal(example.source, 'framework');
      assert.equal(example.code, (await told(tour, 'type/tracking')).code);
      const tracking = example.settings.find(({ name }) => name === 'tracking')!;
      assert.equal(tracking.value, 0.35);
      assert.deepEqual(
        tracking.lines.map((line) => example.code.split('\n')[line - 1]!.trim()),
        ['style={{ fontSize: 3.6, letterSpacing: 0.35 }}'],
      );
      const browserCode = new URL(exactCode);
      browserCode.searchParams.set('view', 'html');
      await openLinks(browserCode.href, /style=\{\{ fontSize: 3\.6, letterSpacing: 0\.35 \}\}/u);
      const json = `${relay}/s/${id}/state`;
      const { readAgain, ...liveState } = (await (await fetch(json)).json()) as {
        readAgain: string;
        connected: boolean;
        place: string;
        framework: string;
        values: Record<string, number>;
      };
      assert.notEqual(
        new URL(readAgain).pathname,
        new URL(currentValues).pathname,
        'the next read has a fresh URL path',
      );
      assert.deepEqual(liveState, {
        connected: true,
        place: 'type/tracking',
        framework: 'react',
        values: { tracking: 0.35 },
      });
      assert.ok(current.includes(skillUrl));
      const set = action(current, 'set', 'type/tracking');
      const value = Number(new URL(set).searchParams.get('tracking'));
      const before = await told(tour, 'type/tracking');
      assert.equal((await fetch(set, { method: 'HEAD' })).status, 200);
      const after = await told(tour, 'type/tracking');
      assert.equal(after.rev, before.rev);
      assert.equal(after.params[0]!.value, before.params[0]!.value);
      const browserLink = new URL(set);
      assert.equal(browserLink.searchParams.has('rev'), false);
      browserLink.searchParams.set('utm_source', 'chatgpt.com');
      await openLinks(browserLink.href, /0\.35[^\n]*1\.2/u);
      assert.equal(value, 1.2);
      await openLinks(skillUrl);
      assert.equal(await place(tour), 'type/tracking');
      const changed = await told(tour, 'type/tracking');
      assert.equal(changed.params[0]!.value, value);
      assert.equal(changed.framework, 'react');
      const browse = `${relay}/s/${id}/do/1/describe`;
      const cast = await openLinks(
        `${browse}?place=ink/cast-shadow&detail=code&framework=react&view=html`,
        /<directionalLight[\s\S]*castShadow/u,
      );
      const setup = cast.find((href) => new URL(href).searchParams.get('detail') === 'file')!;
      await openLinks(setup, /<Canvas[^\n]*renderer=\{\{ shadows: true \}\}[\s\S]*<mesh receiveShadow/u);
      const projected = await fetch(`${browse}?place=flow/project&detail=code&framework=react&view=json`);
      const reference = ((await projected.json()) as { example: Example }).example;
      assert.equal(reference.source, 'reference');
      assert.match(reference.code, /projectTextFlowBounds/u);
      assert.deepEqual(reference.settings[0]!.lines, []);
      const referenceFile = await fetch(`${browse}?place=flow/project&detail=file&framework=react&view=json`);
      assert.equal(((await referenceFile.json()) as { example: Example }).example.file, undefined);
      assert.equal(await place(tour), 'type/tracking');
      assert.equal((await told(tour, 'type/tracking')).framework, 'react');
    } finally {
      await tour.context().close();
    }
  });

  await step('a typical tour is small: connect, find, go, guide, change a value, code', async () => {
    const tour = await open(`${base}/`);
    const id = /#s=([\w-]{22})$/u.exec((await tour.getAttribute('#relay .phone-link', 'href'))!)![1]!;
    const at = `${relay}/s/${id}`;
    weigh('static skill.md', await (await fetch(`${base}/skill.md`)).text());
    weigh('static llms.txt', await (await fetch(`${base}/llms.txt`)).text());
    weigh('tools.json (MCP tool list)', await (await fetch(`${base}/agent/tools.json`)).text());
    const parts = [
      weigh('look at the plan', await get(`${at}/do/1/look`)),
      weigh('find', await get(`${at}/do/2/find?q=letter+spacing`)),
      weigh('focus an exhibit', await get(`${at}/do/3/focus?place=type/tracking`)),
      weigh('describe guide', await get(`${at}/do/4/describe?place=type/tracking&detail=guide`)),
      weigh('set a value', await get(`${at}/do/5/set?place=type/tracking&tracking=0.4`)),
      weigh('describe code', await get(`${at}/do/6/describe?place=type/tracking&detail=code`)),
    ];
    weigh('describe summary', await get(`${at}/do/7/describe?place=type/tracking`));
    weigh('describe params', await get(`${at}/do/8/describe?place=type/tracking&detail=params`));
    weigh('read an API name', await get(`${at}/do/9/read?name=three%23Text`));
    weigh('look at an island', await get(`${at}/do/10/focus?place=paragraph`));
    for (const part of parts) assert.ok((part.split('open next:\n')[1] ?? '').split('\n- ').length <= 5, part);
    sizes['a tour: look, find, go, guide, set, code'] = parts.reduce(
      (sum, part) => sum + Math.round(part.length / 4),
      0,
    );
    await tour.context().close();
    return Object.entries(sizes)
      .map(([name, tokens]) => `\n        ${tokens} tokens  ${name}`)
      .join('');
  });
} finally {
  await browser.close();
  mine0?.stop();
}
console.log(failed === 0 ? `all passed through ${base}` : `${failed} failed through ${base}`);
process.exitCode = failed === 0 ? 0 : 1;
