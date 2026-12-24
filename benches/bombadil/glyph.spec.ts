// The Bombadil specification: what to do to the page, and what must hold in every state it reaches.
import { always, eventually, now } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction, weighted } from '@antithesishq/bombadil/browser';

import type { PageState } from '../src/bombadil/contract.ts';
import { RULES, type Property } from './properties.ts';

const page = extract(({ window }) => {
  const bombadil = (window as unknown as { glyphBombadil?: { state: PageState } }).glyphBombadil;
  return (bombadil?.state ?? null) as never;
}) as unknown as { readonly current: PageState | null };

const canvas = extract(({ document }) => {
  const box = document.querySelector('#view')?.getBoundingClientRect();
  return box === undefined ? null : { width: box.width, height: box.height };
});

const holds = (property: Property) => always(() => page.current === null || RULES[property](page.current) === null);

/** 1. After any actions a text's glyphs, positions, lines and size are those of a new text made from the same state. */
export const layoutEqualsFresh = holds('layout');
/** 2. The frame on screen is, pixel for pixel, the first frame of a new scene made from the same state. */
export const pixelsEqualFresh = holds('pixels');
/** 3. Caret answers are on grapheme boundaries, forward and back returns, and a hit on a caret finds its place. */
export const caretAnswersAreValid = holds('caret');
export const selectionIsInsideText = holds('selection');
/** 7. A letter group that a loaded font can draw is never drawn as the missing glyph. */
export const lettersFindTheirFont = holds('fonts');
/** 8. White space, tabs too, takes room and draws nothing. */
export const whiteSpaceIsAGap = holds('spaces');
export const linesAreFull = holds('full');
export const linesFitTheirColumn = holds('narrow');
export const lettersStayOutOfBoxes = holds('boxes');
export const wordsStayWhole = holds('words');
export const tornWordsFillLines = holds('torn');
export const linesStandAsHighAsTheyFit = holds('high');
export const linesAreAligned = holds('aligned');
export const sizesAreTrue = holds('sizes');
export const selectionCoversLines = holds('selected');
export const linesStayWithinLimit = holds('limit');
export const linesStartWithoutSpace = holds('starts');
export const lettersStandInOrder = holds('ordered');
/** 4. No uncaught error, rejected promise, GPU error or unexpected exception. */
export const noErrors = holds('errors');
// Bombadil's own watch over the same page, which does not depend on what the page reports.
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults/properties';
/** 5. A refused or failed update throws exactly once; properties 1 and 2 show that nothing else changed. */
export const failuresAreReported = holds('failures');
/** 6. An unchanged frame makes no engine call and no upload, and a disposed handle leaves nothing behind. */
export const idleDoesNothing = holds('idle');
export const releaseReturnsEverything = holds('released');
/** The page finishes every frame it was asked for. */
export const framesFinish = always(
  now(() => page.current !== null && page.current.finished < page.current.requested).implies(
    eventually(() => page.current !== null && page.current.finished >= page.current.requested).within(20, 'seconds'),
  ),
);
export const pageStarts = eventually(() => page.current?.ready === true).within(60, 'seconds');

const act = registerCustomAction('act', async (_document, window, name: string) => {
  await (window as unknown as { glyphBombadil: { act(name: string): Promise<void> } }).glyphBombadil.act(name);
});

const ready = () => page.current?.ready === true && page.current.fatal === null;
const named = (names: readonly string[]) => actions(() => (ready() ? names.map((name) => act(name)) : ['Wait']));

const point = (x: number, y: number) => ({ x: Math.round(x), y: Math.round(y) });
const SPOTS = [0.08, 0.2, 0.35, 0.5, 0.7, 0.9];
const spots = () => {
  const { width, height } = canvas.current ?? { width: 0, height: 0 };
  return width === 0 ? [] : SPOTS.flatMap((x) => SPOTS.map((y) => point(x * width, y * height)));
};

const pointer = actions(() => {
  if (!ready()) return [];
  const places = spots();
  return places.flatMap((from, index) => {
    const to = places[(index * 7 + 11) % places.length]!;
    return [
      { MouseDrag: { from, to, steps: 4, delayMillis: 1 } },
      { MouseDrag: { from, to: from, steps: 1, delayMillis: 1 } },
    ];
  });
});

const KEYS = { Backspace: 8, Enter: 13, End: 35, Home: 36, Left: 37, Up: 38, Right: 39, Down: 40, Delete: 46 };
const typing = actions(() =>
  ready() && page.current?.selection !== null
    ? [
        { TypeText: { text: { Regexp: '[a-zA-Z ,.]{1,8}' } } },
        { TypeText: { text: { Regexp: '[\u0627-\u063a\u0641-\u064a ]{1,6}' } } },
        { TypeText: { text: { Regexp: '[\u0905-\u0939][\u093e-\u094d]?[\u0915-\u0939]' } } },
        { TypeText: { text: { Regexp: '[\uac00\uac01\ud55c\uae00\u1112\u1161\u11ab]{1,4}' } } },
        { TypeText: { text: { Regexp: '[a-c]?[\t \u00a0\u3000]{1,3}' } } },
        { TypeText: { text: { Regexp: '[\u093e-\u094c]{1,2}' } } },
        { TypeText: { text: { Regexp: '[\u0995-\u09a8](\u09cd[\u09a4-\u09a8])?[\u09be-\u09c3]?' } } },
        {
          TypeText: {
            text: { CharSet: [{ Literal: '👩‍👧' }, { Literal: '👍🏽' }, { Literal: '文字' }, { Literal: 'e\u0301' }] },
          },
        },
      ]
    : [],
);
const keys = actions(() =>
  ready() && page.current?.selection !== null
    ? Object.values(KEYS).flatMap((code) => [{ PressKey: { code } }, { PressKey: { code, shift: true } }])
    : [],
);

const wheel = actions(() =>
  ready() ? [-120, 60, 120].map((y) => ({ Scroll: { origin: point(100, 100), delta: { x: 0, y } } })) : [],
);
const viewport = actions(() =>
  ready()
    ? [
        [832, 648],
        [500, 500],
        [1024, 768],
      ].map(([width, height]) => ({ SetViewport: { width: width!, height: height! } }))
    : [],
);

export const everything = weighted([
  [40, named(['insert', 'delete', 'paste', 'replace', 'breaks', 'retext', 'burst'])],
  [35, named(['strays', 'sizes', 'sizes', 'flowing', 'column', 'tight', 'linked'])],
  [25, named(['style', 'span', 'font', 'direction', 'width', 'align', 'nudge', 'nudge'])],
  [10, named(['add', 'remove', 'move', 'read'])],
  [8, named(['refuse', 'layout-throws', 'trap'])],
  [4, named(['clear', 'recreate'])],
  [12, pointer],
  [20, typing],
  [12, keys],
  [4, wheel],
  [2, viewport],
]);
