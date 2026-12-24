import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ways } from '../src/agent/hand.js';
import { first, FRONT, sections } from '../src/agent/guide.js';
import { INSTRUCTIONS, SERVER, TOOLS } from '../src/agent/tools.js';
import { ISLANDS, STOPS, type Param } from '../src/islands/index.js';

import { connectPage } from './connect-page.mjs';
import { filesOf, linksOf, load } from './knowledge.mjs';

// tsx scripts/agent.mts [folder]   Writes what an agent can read of the site with no page open: /skill.md, /llms.txt
// (every exhibit in a line), one small page for each exhibit, the MCP tools the relay passes on, what the page looks
// questions up in, and the small page a phone opens from the QR code. With no folder it prints them as JSON, which is
// how the build takes them (scripts/agent-plugin.mts). Depth is linked to on GitHub, never copied.
/** Where the relay is reached: an address, or a path on the site's own origin. */
const RELAY = process.env['VITE_RELAY'] ?? '/glyph';
/** Where the site sits on its host: `/docs`, or nothing. The build says. */
const HOME = process.env['SITE_HOME'] ?? '/docs';
const known = load();

const range = ({ name, value, min, max, step, options }: Param): string =>
  options === undefined
    ? `- \`${name}\` starts at ${value}, from ${min} to ${max} in steps of ${step}`
    : `- \`${name}\` starts at ${value}, one of ${options.join(', ')}`;

const files = new Map<string, string>();

files.set(
  'agent/tools.json',
  `${JSON.stringify({ serverInfo: SERVER, instructions: INSTRUCTIONS, tools: TOOLS }, null, 2)}\n`,
);

const contents = first(
  'static',
  (place) => `${HOME}/${place}`,
  () => '',
);
files.set(
  'skill.md',
  `${FRONT}${contents}

## Start

Addresses that begin with / are on the site this file came from. Driving the person's page needs a session.

- **With one** (a link like \`${RELAY}/s/<session>/skill.md\` in the person's prompt, or a 22-character name): read \`${RELAY}/s/<session>/skill.md\`. It is this guide with addresses to open, and it says what is on their screen now.
- **Without one**: open \`${RELAY}/s/new\`. It proposes a name and answers with a link to open on the person's screen, which makes it a session, and an address to wait at until their page is there.
- **MCP**, when it is set up: \`${RELAY}/mcp\`, no sign-in; call get_guide first.
- **To read without driving anything**: \`${HOME}/llms.txt\` lists every exhibit, each with a small page and links to the docs and source on GitHub.
`,
);

files.set(
  'llms.txt',
  `# Glyph

> GPU text and vector shapes for the web: fonts baked ahead of time, shaped and laid out in the browser, drawn with Three.js, React Three Fiber, TresJS, TypeGPU or PixiJS. This site documents it as ${ISLANDS.length} sections holding ${STOPS.size} exhibits. Each has a small page here, with links to the docs and the source on GitHub. An agent can also guide a person through the open site, live: see [the skill](${HOME}/skill.md).

${sections()
  .map(
    ({ slug, title, about, exhibits }) =>
      `## ${title}\n\n${about}\n\n${exhibits.map((one) => `- [${one.title}](${HOME}/agent/${slug}/${one.slug}.md): ${one.line}`).join('\n')}`,
  )
  .join('\n\n')}
`,
);

for (const { slug, title, exhibits } of ISLANDS)
  for (const exhibit of exhibits) {
    const id = `${slug}/${exhibit.slug}`;
    const node = known.nodes[id];
    const read = linksOf(known, id);
    files.set(
      `agent/${id}.md`,
      `# ${exhibit.title}

${exhibit.summary}

- Good for: ${exhibit.use}
- Know first: ${exhibit.note}
- On the site: \`${HOME}/${id}\`, in the island ${title}
- What it looks like: ${known.pictures[id]}

## Values

${exhibit.params.length === 0 ? 'None.' : exhibit.params.map(range).join('\n')}
${node?.more === undefined ? '' : `\n## More\n\n${node.more.trim()}\n`}${
        read.length === 0
          ? ''
          : `\n## Read on\n\n${read.map(({ title: name, url }) => `- ${name}: ${url}`).join('\n')}\n`
      }${node === undefined || node.api.length === 0 ? '' : `\n## Uses\n\n${node.api.join(', ')}\n`}${
        node === undefined || node.related.length === 0 ? '' : `\nRelated: ${node.related.join(', ')}\n`
      }`,
    );
  }
for (const [name, text] of filesOf(known)) files.set(name, text);

// The page a phone opens from the QR code. It only fills in a prompt: the session's name is in the address, after
// the #, which no server is sent.
const offered = ways(RELAY.startsWith('/') ? `__O__${RELAY}` : RELAY, '__S__').map(
  ({ id, label, href, copy, second }) => ({
    label,
    href,
    copy,
    second,
    // A phone has no terminal and none of the desktop apps.
    computer: second === true || id === 'opencode',
  }),
);
files.set('agent/open.html', connectPage(offered));

const [, , folder] = process.argv;
if (folder === undefined) process.stdout.write(JSON.stringify(Object.fromEntries(files)));
else {
  for (const [name, text] of files) {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  console.log(`${files.size} files for agents in ${folder}`);
}
