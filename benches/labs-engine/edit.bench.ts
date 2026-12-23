import { assert, bench, group, ms } from '@pmndrs/labs';

import { arms } from './arms.ts';

interface Session {
  readonly text: () => readonly number[];
  replace(start: number, deleted: number, inserted: readonly number[]): { ms: number; glyphs: number };
  resize(width: number): { ms: number; glyphs: number };
  dispose(): void;
}

// The same edits in the same places through both layout engines, down to the instances they publish. Each replay is one
// trace of 200 edits, and the time is the engine's own call.
const { flat } = arms;
if (flat !== undefined) {
  const { createRawEngineSession } = (await import(flat.session)) as {
    createRawEngineSession(options: object): Promise<{
      createEditSession(): Session;
      createFlatSession(): Session;
    }>;
  };
  const letters = Array.from('the quick brown fox jumps over a lazy dog ', (letter) => letter.charCodeAt(0));
  const edits: Record<string, (session: Session, index: number, place: number) => { ms: number; glyphs: number }> = {
    'type at the end': (session, index) =>
      session.replace(session.text().length, 0, [letters[index % letters.length]!]),
    'type in the middle': (session, index) =>
      session.replace((session.text().length >> 1) + (index % 40), 0, [letters[index % letters.length]!]),
    'type anywhere': (session, index, place) =>
      session.replace(Math.floor(place * session.text().length), 0, [letters[index % letters.length]!]),
    'change the width': (session, index) => session.resize(600 - 4 * Math.abs((index % 150) - 75)),
  };
  for (const glyphs of [1_000, 22_000]) {
    for (const [name, edit] of Object.entries(edits)) {
      group(`${name}, ${glyphs.toLocaleString('en')} glyphs, wasm @edit`, () => {
        for (const engine of ['flat', 'today']) {
          bench.frames<number>(
            engine,
            {
              baseline: engine === 'flat',
              metric: 'engine',
              hz: 'uncapped',
              warmup: 40,
              samples: 200,
              seed: 1,
            },
            async function* () {
              const raw = await createRawEngineSession({ glyphs, wasmPath: flat.wasm });
              const session = engine === 'flat' ? raw.createFlatSession() : raw.createEditSession();
              let index = 0;
              let most = 0;
              yield {
                input: ({ random }) => random(),
                step({ input }) {
                  const result = edit(session, index, input);
                  index += 1;
                  most = Math.max(most, result.glyphs);
                  return { engine: ms(result.ms) };
                },
              };
              // An edit publishes only what it changed, so the longest publication of the trace is the one to check.
              assert(most > 0, 'the engine published no text');
              session.dispose();
              return { snapshot: most };
            },
          );
        }
      });
    }
  }
}
