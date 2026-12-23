// One retry rule for every framework entry: a failed `glyph.init()` or font load is tried again only when someone asks
// for it, and then by one request. Each scenario runs in its own process, since Glyph starts once per process.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../support/init-recovery-scenario.mjs', import.meta.url));

const INIT = 'simulated text shaper request failure';
const FONT = 'baked font request failed';
/** What a step observed: requests so far, the texts shown, and the errors caught since the step before. */
const at = (step, init, fonts, shown, caught = []) => ({ step, init, fonts, shown, caught });

/** Rendering again requests nothing, each retry requests the font once, and a font that is back needs one retry. */
const oneRequestPerRetry = [
  at('failed', 1, 1, [], [FONT]),
  at('rendered again', 1, 1, []),
  at('retried, still failing', 1, 2, [], [FONT]),
  at('back, before a retry', 1, 2, []),
  at('retried', 1, 3, ['text']),
];

/** Both React entries must do exactly this. */
const react = {
  'init fails repeatedly': [
    at('failed', 1, 0, [], [INIT]),
    at('rendered again', 1, 0, []),
    at('reset 1', 2, 0, [], [INIT]),
    at('reset 2', 3, 0, [], [INIT]),
    at('reset 3', 4, 0, ['one', 'two']),
  ],
  'two boundaries share a retry': [at('failed', 1, 0, [], [INIT, INIT]), at('both reset', 2, 0, ['one', 'two'])],
  'an application boundary': [
    at('failed', 1, 0, [], [INIT]),
    at('remounted alone', 1, 0, [], [INIT]),
    at('glyph.init(), remounted', 2, 0, ['text']),
  ],
  'a remount joins the application attempt': [
    at('failed', 1, 0, [], [INIT]),
    at('remounted during glyph.init()', 2, 0, []),
    at('glyph.init() done', 2, 0, ['text']),
  ],
  'errorFallback passes an init failure on': [at('failed', 1, 0, [], [INIT]), at('reset', 2, 1, ['text'])],
  'a font given as a prop': oneRequestPerRetry,
  'a font from a hook': oneRequestPerRetry,
  // A preload is an explicit request for its font, so it loads a failed one again. It never starts Glyph again.
  'a preload': [
    at('failed', 1, 0, [], [INIT]),
    at('preloaded again', 1, 0, [], [INIT]),
    at('rendered', 1, 0, [], [INIT]),
    at('reset, no font', 2, 1, [], [FONT]),
    at('preloaded, no font', 2, 2, [], [FONT]),
    at('preloaded', 2, 3, []),
    at('reset', 2, 3, ['text']),
  ],
  'a provider inside the boundary': oneRequestPerRetry,
  'a provider outside the boundary': oneRequestPerRetry,
  'a table another provider holds': oneRequestPerRetry,
  'errorFallback and dismiss': oneRequestPerRetry,
  'two fonts fail together': [
    at('one text shown', 1, 1, ['loaded']),
    at('failed', 1, 2, ['loaded'], [FONT]),
    at('reset', 1, 4, ['loaded', 'one', 'two']),
  ],
  'the application loads the font itself': [
    at('failed', 1, 1, [], [FONT]),
    at('font.load(), remounted', 1, 2, ['text']),
  ],
  'the application loads a font without a format': [
    at('failed', 1, 1, [], [FONT]),
    at('font.load(), remounted', 1, 2, ['text']),
  ],
};

/** The engine stops under a mounted text: `reset` restarts it, and waits for it before the children mount again. */
const engineStops = (...reported) => [
  at('measured', 1, 0, ['width']),
  at('stopped after 1 restart', 1, 0, [], ['the text engine trapped and is restarting', ...reported]),
  at('reset twice, 2 restarts', 1, 0, [], ['simulated allocation failure']),
  at('reset with memory', 1, 0, ['width']),
];

const scenarios = {
  react: { ...react, 'the engine stops': engineStops() },
  'pixi3d/react': {
    ...react,
    'the engine stops': engineStops(
      'reported: the text engine is restarting',
      'reported: the text engine could not be restarted; await glyph.init() to try again',
    ),
  },
  vue: {
    // The three providers each report the failure once. What is mounted waits for the attempt that succeeds.
    'mounted text recovers in place': [
      at('failed', 1, 0, [], [INIT, INIT, INIT]),
      at('another text mounted', 1, 0, [], [INIT]),
      at('glyph.init() failed again', 2, 0, [], [`glyph.init(): ${INIT}`]),
      at('glyph.init()', 3, 0, ['awaited', 'late', 'named', 'one', 'two']),
    ],
    'a root that arrives after its text joins the canvas': [
      at('failed', 1, 0, [], [INIT]),
      at('glyph.init()', 2, 0, ['one']),
      at('a render that trapped', 2, 0, ['one'], ['reported: the text engine trapped and was restarted']),
    ],
    'a remount still works': [
      at('failed', 1, 0, [], [INIT]),
      at('preloaded', 1, 0, [], [INIT]),
      at('remounted', 2, 0, ['two']),
    ],
    'the engine stops': [
      at('measured', 1, 0, ['width']),
      at('stopped', 1, 0, [], ['the text engine trapped and is restarting']),
      at(
        'glyph.init(), 2 restarts',
        1,
        0,
        [],
        [
          'glyph.init(): simulated allocation failure',
          'the text engine could not be restarted; await glyph.init() to try again',
        ],
      ),
      at('glyph.init() with memory', 1, 0, ['width']),
    ],
    'a failed font is loaded again by a remount': [
      at('failed', 1, 1, [], [FONT]),
      at('glyph.init()', 1, 1, []),
      at('remounted', 1, 2, ['two']),
    ],
    'a failed font from a hook is loaded again by a remount': [
      at('failed', 1, 1, [], [FONT, FONT]),
      at('remounted, still failing', 1, 2, [], [FONT]),
      at('remounted', 1, 3, ['retried']),
    ],
    'text unmounted before the retry stays gone': [
      at('failed', 1, 0, [], [INIT]),
      at('removed', 1, 0, []),
      at('glyph.init()', 2, 0, []),
    ],
  },
};

const concurrency = Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)));
describe('recovery', { concurrency }, () => {
  for (const [entry, expected] of Object.entries(scenarios)) {
    for (const [scenario, steps] of Object.entries(expected)) {
      test(`${entry}: ${scenario}`, { timeout: 60_000 }, async ({ signal }) => {
        const { stdout } = await run(process.execPath, [script, entry, scenario], { signal });
        assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)), steps);
      });
    }
  }
});
