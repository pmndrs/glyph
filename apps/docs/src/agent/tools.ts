/**
 * What the site tells agents about itself, in one place: who the server is, how to be a good guide, and the tools.
 * The page answers by these, and the build writes them to `/agent/tools.json` and `/skill.md`, so the relay that
 * carries them has no words of its own.
 */
const FRAMEWORK_IDS = ['three', 'react', 'vue', 'typegpu', 'pixi', 'pixi-react'] as const;

export const SERVER = { name: 'glyph-site', title: 'Glyph site guide', version: '0.3.0' } as const;

/** All a model must know before its first call. The rest comes back from get_guide. */
export const INSTRUCTIONS =
  "Drives the Glyph documentation site (GPU text and vector shapes for the web) on the person's own screen while they watch. Call get_guide first, with the session link or name from their prompt if they gave one: it joins their page and returns the guide. Call look at the start of every turn to read the current exhibit and settings.";

export const sessionGuide = (base: string): string => `${base}/skill.md?view=html`;

/** The same single-link connection prompt is used on desktop and from the phone QR. */
export const promptFor = (relay: string, session: string): string =>
  `Read this Glyph session guide.

${sessionGuide(`${relay}/s/${session}`)}

Tell me when you’ve read the guide and wait for my question. When I ask about Glyph, use the guide to find an example and the live action links to show it. Use the live response to confirm what changed. For implementation advice, use the exact framework code and its complete setup file.`;

const session = {
  type: 'string',
  maxLength: 300,
  description:
    "The session's 22-character name or a link that carries it, from the person's prompt. Leave out if they gave none.",
} as const;
const place = (what: string): { type: 'string'; maxLength: number; description: string } => ({
  type: 'string',
  maxLength: 80,
  description: what,
});
const framework = {
  type: 'string',
  enum: FRAMEWORK_IDS,
  description: 'The library the code is written for. Only "three" runs on the page; the others are shown.',
} as const;
const values = {
  type: 'object',
  additionalProperties: { type: ['number', 'string'] },
  description: 'Names and new values, such as {"tracking": 0.2}. Numbers are held to their range and step.',
} as const;
const code = {
  type: ['string', 'null'],
  maxLength: 6000,
  description: "The whole new code for the board, or null to put the exhibit's own back.",
} as const;

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Changes what one page shows, and nothing that outlasts it. */
const SHOW = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const tool = (
  name: string,
  title: string,
  description: string,
  properties: Record<string, unknown>,
  required: readonly string[],
  annotations: typeof READ | typeof SHOW,
) => ({
  name,
  title,
  description,
  inputSchema: { type: 'object', properties: { session, ...properties }, required, additionalProperties: false },
  annotations,
});

export const TOOLS = [
  tool(
    'get_guide',
    'Start here: join the page and get the guide',
    'Call this first, before any other tool. With the session link or name from the person\'s prompt it joins their page; with none it proposes a name, which becomes a session once a page opens the link the answer gives. Returns how to guide and the contents: every section with one sentence to match a question to, and its exhibits. With topic, returns one part instead: a section\'s name for its exhibits with a line each (when you need to choose between them), "code" before you write on a board.',
    {
      topic: {
        type: 'string',
        maxLength: 40,
        description: 'A section\'s name such as "type", or "code". Leave out the first time.',
      },
    },
    [],
    READ,
  ),
  tool(
    'wait',
    'Wait for the page to open',
    'Use after an answer said no page is open and you opened or handed over its link. Holds for up to 23 seconds until the page is there, then answers with a look at it; call again if it is not there yet.',
    {},
    [],
    READ,
  ),
  tool(
    'look',
    'See what is on screen',
    'Use whenever you are unsure what the person sees, and after they have been using the page. Says where the page is, what is in view and what they did since your last call. Cheap.',
    {},
    [],
    READ,
  ),
  tool(
    'focus',
    'Go to a place',
    'Use to show the person something: moves their view to a section ("type"), an exhibit ("type/tracking") or the whole plan (""), waits for the move to end, and says what is there. With framework, also turns every board to that library\'s code.',
    { place: place('Where to go: "" for the whole plan, an island, or island/exhibit.'), framework },
    ['place'],
    SHOW,
  ),
  tool(
    'describe',
    'Read about a place',
    'Use when you need more about a place than focus said, without moving the view. detail: "summary" (default, short), "guide" (what to know first, more than the page shows, and links to the docs and source on GitHub), "params" (every value and its range), "code" (exact board source with structured live settings and source lines), "file" (the source and complete setup in that framework).',
    {
      place: place('What to read about. Leave out for the place in view.'),
      detail: { type: 'string', enum: ['summary', 'params', 'code', 'file', 'guide'] },
      framework,
    },
    [],
    READ,
  ),
  tool(
    'find',
    'Find where a question is answered',
    "Use when the contents do not make the right place obvious. Takes a question in the person's own words and answers with the few exhibits, documentation pages and API names that fit it best, places first. Use it to go from what they ask to where to take them.",
    { q: { type: 'string', maxLength: 200, description: 'The question, or a few words of it.' } },
    ['q'],
    READ,
  ),
  tool(
    'read',
    'Read one API name',
    'Use when the person asks about one name of the library. Gives its signature, its comment, its members and a link to its source on GitHub. Names are as find and describe give them: "three#Text", "#TextStyle.letterSpacing", or just "Text".',
    { name: { type: 'string', maxLength: 120, description: 'The export, optionally with .member.' } },
    ['name'],
    READ,
  ),
  tool(
    'set_params',
    "Change an exhibit's values",
    'Use to make a point visible: goes to an exhibit and sets one or more of its values, as dragging them would. Says what changed. Names and ranges are in describe with detail "params"; a wrong one is refused with the right ones.',
    { place: place('The exhibit, as island/exhibit.'), values },
    ['place', 'values'],
    SHOW,
  ),
  tool(
    'write_code',
    "Replace the code on an exhibit's board",
    'Use when the person wants to see different code run; call get_guide with topic "code" first. Goes to an exhibit and replaces the Three.js code on its board with yours, which runs at once in the site\'s own small interpreter. If it does not run, the answer has the line and the reason and the board is put back. null restores the exhibit\'s own code.',
    { place: place('The exhibit, as island/exhibit.'), code },
    ['place', 'code'],
    SHOW,
  ),
  tool(
    'run_steps',
    'Do several things in a row',
    'Use for a short sequence you are sure of, to save round trips. Runs up to 12 steps in order and stops at the first that fails. Each step is {"tool": "focus" | "set_params" | "write_code" | "describe" | "look" | "wait", …that tool\'s arguments}; wait takes {"seconds": up to 5}. Use it for a short sequence you are sure of.',
    {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 12,
        items: {
          type: 'object',
          properties: {
            tool: { type: 'string', enum: ['focus', 'set_params', 'write_code', 'describe', 'look', 'wait'] },
          },
          required: ['tool'],
        },
      },
    },
    ['steps'],
    SHOW,
  ),
  tool(
    'screenshot',
    'Take a picture of the screen',
    'Use only when the person asks what you see, or words are not enough: it is costly. A JPEG of what the page is drawing now, at most 1024 pixels wide.',
    {},
    [],
    READ,
  ),
] as const;
