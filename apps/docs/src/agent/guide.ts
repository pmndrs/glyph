import sentences from '../../knowledge/contents.json' with { type: 'json' };
import { ISLANDS, LIVE } from '../islands/index.js';
import { microGuide } from '../islands/micro.js';

/**
 * The first thing an agent is given, and the few things it asks for by topic. Each fact about guiding has its home
 * here once: the page answers with it over both doors, and the build writes it to /skill.md.
 */
interface Section {
  readonly slug: string;
  readonly title: string;
  /** One sentence to match what a person asks to. */
  readonly about: string;
  readonly exhibits: readonly { readonly slug: string; readonly title: string; readonly line: string }[];
}
export const sections = (): Section[] =>
  ISLANDS.map(({ slug, title, about, exhibits }) => ({
    slug,
    title,
    about: LIVE && slug === 'micro' ? microGuide : ((sentences as Record<string, string | undefined>)[slug] ?? about),
    exhibits: exhibits.map((one) => ({ slug: one.slug, title: one.title, line: one.use || one.summary })),
  }));

export const FRONT = `---
name: glyph-site-guide
description: Use this when the person wants to be shown how to draw, lay out, style, animate or edit text or vector shapes on the GPU in a web page — crisp text in Three.js, React Three Fiber, TresJS, PixiJS or TypeGPU, paragraphs and line breaking, text around shapes, fonts and fallback, other scripts, selection and typing, many labels at once${LIVE ? ', or text in a few kilobytes' : ''} — and the Glyph documentation site is open on their screen or can be opened. Use it even when they do not say Glyph but ask how to do one of these and would rather see it than read about it. It drives their own page while they watch: goes to the exhibit that answers the question, changes its values, rewrites the code on its board, and gives links to the docs and source for depth.
---
`;

/** How to work, and what defies expectation. Everything else an agent would do right untold. */
const PROCEDURE = `You are showing a person around the Glyph documentation site, which is open on their own screen while they watch.

1. At the start of each turn, read the active exhibit, framework, and values. In a browser, reopen the original session guide. In a script, fetch /state or the current-values link. With MCP, use the look tool. Then navigate to the exhibit that answers the question.
2. Use the action links when the person asks to navigate or edit. If a read link is unavailable, continue with the requested action and verify its result. For a question about the current state, report the values returned by a successful read.
3. Only when they want more than the page shows: describe with detail "guide" for the facts and the links to docs and source on GitHub, "code" for the code, read for one API name.
4. When using a browser, keep the original session guide URL for the next turn.

## Gotchas

- Only Three.js code runs on a board. The other libraries' code is shown, not run. Load topic "code" before you write any.${
  LIVE ? '\n- The micro boards are drawn by Glyph. Ask describe for the link to the corresponding micro demo.' : ''
}
- No page open is not an error: the answer is a link. Open it on their screen (\`open\`, \`xdg-open\` or \`start "" \` with the link if you have a shell there, else hand them the link), then wait as the answer says. There is nothing for them to type.
- The open page applies live actions. If it closes, reopen the same session link to restore its last saved scene and continue.
- A picture of the screen is costly. Take one only when asked or when words fail.`;

const TOPICS_MCP = `A section's list is get_guide with its name as topic: each exhibit with one line. Topic "code" before writing on a board.`;

/** `at` writes a place the way this door reaches it: a name for a tool, an address to open. */
export function first(
  door: 'mcp' | 'http' | 'browser' | 'static',
  at: (place: string) => string,
  topic: (name: string) => string,
): string {
  const how =
    door === 'mcp'
      ? `${TOPICS_MCP} A place name is also the page's address on the site: /type/tracking.`
      : door === 'http'
        ? `Open a section's address to go there; its answer is its list of exhibits. The HTTP topic explains the framework argument. More: writing code on a board ${topic('code')} · building addresses yourself or POSTing ${topic('http')}`
        : door === 'browser'
          ? `On each follow-up, reopen the original session guide URL supplied at Connect. It has the current exhibit, values, and live action links. Follow links from the page you opened on this turn. If an action request errors, reopen the original session guide to check whether it applied. Use “Show React Three Fiber on the code board” to display that framework, and use the links under Live actions to adjust values.`
          : 'Each section is a path on this site; its exhibits are under it, as /type/tracking.';
  return `# Glyph site guide

${PROCEDURE}

## Contents

${how}

${sections()
  .map(
    ({ slug, title, about, exhibits }) =>
      `- ${at(slug)} — ${title}: ${about}\n  ${exhibits.map((one) => one.slug).join(', ')}`,
  )
  .join('\n')}`;
}

/** One section: its exhibits, each with where it is, its name and one sentence. */
export const section = ({ slug, title, about, exhibits }: Section, at: (place: string) => string): string =>
  `${title}: ${about}\n\n${exhibits.map((one) => `- ${at(`${slug}/${one.slug}`)} — ${one.title}: ${one.line}`).join('\n')}`;

export const CODE = `Writing code on a board

1. Read what is there: describe with detail "code". For Three.js that is exactly what write_code takes back.
2. Change it and send the whole code, at most 6,000 characters. It replaces the board's code and runs at once.
3. If it does not run, the answer has the line, the column and the reason, and the board is put back as it was. Fix that line and send it again.
4. null puts the exhibit's own code back.

- The code runs in the site's own small interpreter, not in a JavaScript engine: a part of the language, and only the names the exhibit's own code uses (three, scene, the fonts, Shape and so on). An unknown name or form is refused with its line. Build on what describe showed.
- No imports, no network, no timers, and loops and allocations are bounded.
- Writing turns every board to Three.js, since that is what draws the page.
- A whole runnable file for the person to take away is describe with detail "file", in any of the libraries. It is not what the board runs.`;

/** How the plain addresses work, for an agent that can run commands. \`{base}\` is the session's address. */
export const HTTP = `Plain addresses

Every operation is a GET under {base}. Any number serves as the step when you write an address yourself; change it each time so nothing is served from a cache.

- {base}/do/1/look
- {base}/do/2/focus?place=type/tracking (add &framework=react to turn the boards to another library)
- {base}/do/3/describe?place=type/tracking&detail=guide (detail: summary, guide, params, code, file)
- {base}/do/4/set?place=type/tracking&tracking=0.4
- {base}/do/5/find?q=letter+spacing · {base}/do/6/read?name=three%23Text
- {base}/do/7/guide?topic=type (a section, or code)
- {base}/do/8/screenshot (a JPEG)
- New code: POST {"place":"type/tracking","code":"…"} as JSON to {base}/do/9/write; short code also fits in ?code=, and ?reset=1 puts the exhibit's own back.
- Several steps: POST {"steps":[{"tool":"focus","place":"type"}, …]} to {base}/do/10/steps.

MCP does the same with the same words, with no sign-in: {mcp}`;
