/* @workflow { "name": "benchmark:wrapped-lines", "summary": "Compare fresh wrapped lines, run by run, with HarfBuzz's hb-shape, over scripts, widths and directions.", "requirements": "Built @pmndrs/glyph and HarfBuzz 15.2.0's hb-shape on PATH. --bengali=<ttf> adds Bengali, whose source font is not in the repository. --plant=glyphs|advances|places|letter|column|text spoils layouts on purpose. --strict also fails on the known faults it otherwise counts.", "writes": "none" } */
// The browser suite compares an edited text with a fresh one from the same engine, so it cannot see a text that is wrong
// from the start. This does: it lays texts out through the public API and asks HarfBuzz for the glyphs of every line.
//
// What is independent of the engine: the split into scripts, the glyphs, their advances and offsets, the order of the
// runs, and the place of every glyph on its line. What is taken from the engine: which text a line holds, and the bidi
// level and the font of each character.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { bitmap, createFontStack, glyph, glyphFlags, type GlyphLayoutInspection } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import { requireKnownFaults } from './support/known-faults.mts';

const { values: options } = parseArgs({
  args: process.argv.slice(2).filter((argument) => argument !== '--'),
  options: {
    bengali: { type: 'string' },
    strict: { type: 'boolean', default: false },
    // Spoils every tenth layout before it is judged, to show that this kind of fault is caught.
    plant: { type: 'string' },
    seed: { type: 'string', default: '1' },
    texts: { type: 'string', default: '400' },
    widths: { type: 'string', default: '12' },
    only: { type: 'string' },
    show: { type: 'string', default: '3' },
    // One text, instead of the generated ones.
    text: { type: 'string' },
    font: { type: 'string' },
    width: { type: 'string' },
    direction: { type: 'string', default: 'ltr' },
    wrap: { type: 'string', default: 'word' },
    language: { type: 'string' },
  },
});

/** Without `--strict`, known faults are counted, and do not fail the check. */
const strict = options.strict;
if (!strict)
  await requireKnownFaults(['rtl-space-break', 'unsafe-line-end', 'kerned-word-never-breaks', 'fixed-space-break']);
let knownEdges = 0;
let knownSpaces = 0;
let knownFixed = 0;
let knownWords = 0;
let moreCircles = 0;
/** How far a place may be from HarfBuzz's, in pixels: the layout is in 32-bit floats. */
const PLACE_ROUNDING = 0.02;
/** How far a glyph may stand out of the column, for the same reason. */
const COLUMN_ROUNDING = 0.05;
const SIZE = 16;

type FaceName = keyof typeof SOURCES;
const SOURCES = {
  inter: 'inter-v4.1/Inter-Regular.ttf',
  'source-serif-4': 'source-serif-4.005/SourceSerif4-Regular.ttf',
  'dancing-script': 'dancing-script-3.000/DancingScript-Regular.otf',
  'dot-gothic-16': 'dot-gothic-16/DotGothic16-Regular.ttf',
  amiri: 'amiri-1.002/Amiri-Regular.ttf',
  'noto-sans-devanagari': 'noto-sans-devanagari/NotoSansDevanagari.ttf',
  'noto-sans-cjk-showcase': 'noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf',
  // The baked one holds only the syllables of the words below; glyph ids are those of the whole font.
  'noto-sans-hangul': 'noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf',
  'noto-sans-bengali': '',
} as const;

const WORDS = {
  latin: [
    'AVATAR',
    'To',
    'office',
    'fjord',
    'Straße',
    'résumé',
    'e\u0301te\u0301',
    'Việt',
    'a',
    'b',
    'x²',
    '“Quote”',
    'well-known',
    '(12.5%)',
    'Ty.',
  ],
  greek: ['Ελλάδα', 'ΑΥΤΟ', 'ἀρχή', 'λόγος', 'Τ'],
  cyrillic: ['Привет', 'ГУТА', 'ёлка', 'объём', 'Й'],
  arabic: ['السلام', 'لا', 'مُحَمَّد', 'إله', 'العربية', 'بب', 'و', 'كتاب،', '١٢٣', 'لله', 'مـد'],
  devanagari: ['नमस्ते', 'हिन्दी', 'क्षत्रिय', 'स्तर', 'विद्या', 'र्कि', 'श्री', 'क', 'कि।', 'क्\u200dष', '१२३'],
  bengali: ['স্তবক', 'ক্ষেত্র', 'গ্রহণ', 'দ্বারা', 'বাংলা', 'শ্রী', 'পংক্তি', 'র্ক', 'র্\u200dয', 'কি।', 'অক্ষর', '১২৩'],
  // With a syllable in three letters, and one of old Hangul that stays three glyphs.
  hangul: [
    '한국어',
    '글꼴',
    '문단',
    '줄바꿈',
    '가',
    '밟의',
    '\u1112\u1161\u11ab',
    '\u1159\u119e\u11ab',
    'ㄱㅏ',
    '「각」',
  ],
  japanese: ['日本語の', 'テキスト、', '段落。', '「改行」', 'は', 'ガ', '空白なし'],
} as const;
type Script = keyof typeof WORDS;

/** What each font is asked to shape: every script it has. The stack holds all of them, for mixed texts. */
const FONTS: Readonly<Record<FaceName, readonly Script[]>> = {
  inter: ['latin', 'greek', 'cyrillic'],
  'source-serif-4': ['latin', 'greek', 'cyrillic'],
  'dancing-script': ['latin'],
  'dot-gothic-16': ['latin', 'greek', 'cyrillic', 'japanese'],
  amiri: ['arabic', 'latin'],
  'noto-sans-devanagari': ['devanagari'],
  'noto-sans-cjk-showcase': ['japanese'],
  'noto-sans-hangul': ['hangul'],
  'noto-sans-bengali': ['bengali'],
};
const LANGUAGES: Partial<Record<Script, readonly string[]>> = {
  arabic: ['ar', 'ur'],
  devanagari: ['hi', 'mr'],
  bengali: ['bn'],
  japanese: ['ja'],
  hangul: ['ko'],
  latin: ['en', 'tr'],
  cyrillic: ['ru', 'sr'],
};

interface Case {
  readonly font: string;
  readonly text: string;
  readonly width: number;
  readonly direction: 'ltr' | 'rtl' | 'auto';
  readonly wrap: 'word' | 'character';
  readonly language?: string | undefined;
}
interface Run {
  readonly key: string;
  readonly text: string;
  /** How many spaces at its logical end were shaped with it, and are drawn elsewhere. */
  readonly without: number;
  /** How many of its first glyphs the line has, when it was shaped with more text after it. */
  readonly first?: number;
}
/** A stretch of one level, font and script, in UTF-16 offsets. */
interface Piece {
  readonly start: number;
  end: number;
  readonly level: number;
  readonly slot: number;
  readonly script: string;
}
/** A run's glyphs in the order they are drawn: id, advance and offset in font units. */
type Shaped = readonly (readonly [id: number, advance: number, dx: number, dy: number])[];
interface Line {
  readonly text: string;
  /** The runs in the order they are drawn, for each way the line may have been shaped. */
  readonly readings: readonly (readonly Run[])[];
  /** The same runs cut at spaces, where HarfBuzz forgets no dotted circle. */
  readonly apart: readonly Run[] | undefined;
  /** The same runs with the next word still after them. */
  readonly unbroken: readonly Run[] | undefined;
  readonly ids: readonly number[];
  readonly x: readonly number[];
  readonly y: readonly number[];
  readonly advances: readonly number[];
  /** Which glyphs are spaces that hang at the end: nothing of them shows, and the engine may keep their kerning. */
  readonly hanging: readonly boolean[];
  readonly baseline: number;
}
interface Fault {
  readonly kind: 'glyphs' | 'advances' | 'places' | 'column' | 'text';
  readonly line: string;
  readonly detail: string;
}

// --- The engine's side ---

const fontFile = (name: FaceName): string =>
  name === 'noto-sans-bengali'
    ? options.bengali!
    : new URL(`../fixtures/fonts/${SOURCES[name]}`, import.meta.url).pathname;
const names = (Object.keys(SOURCES) as FaceName[]).filter(
  (name) => name !== 'noto-sans-bengali' || options.bengali !== undefined,
);
const format = bitmap({ strikes: [16, 32] });
async function load(name: FaceName) {
  const directory =
    name === 'noto-sans-bengali' || name === 'noto-sans-hangul' ? '../bombadil/fixtures' : '../fixtures/rendering';
  const at = (suffix: string) =>
    readFile(new URL(`${directory}/${name}-bitmap-16-32.font.glb${suffix}`, import.meta.url));
  const bytes = await at('.gz').catch(() => at(''));
  const face = glyph.fontFace(new Blob([bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes]), {
    format,
  });
  await face.load();
  return face;
}
await glyph.init();
const faces = new Map(await Promise.all(names.map(async (name) => [name, await load(name)] as const)));
const unitsPerEm = new Map<FaceName, number>();
for (const name of names) {
  const bytes = await readFile(fontFile(name));
  const tables = bytes.readUInt16BE(4);
  for (let at = 12; at < 12 + tables * 16; at += 16) {
    if (bytes.toString('latin1', at, at + 4) === 'head')
      unitsPerEm.set(name, bytes.readUInt16BE(bytes.readUInt32BE(at + 8) + 18));
  }
}
const MIXED = 'every font';
const stacks = new Map<string, ReturnType<typeof createFontStack>>();
for (const name of [...names, MIXED]) {
  const order = name === MIXED ? names : [name as FaceName];
  const [first, ...rest] = order.map((entry) => faces.get(entry)!);
  stacks.set(name, createFontStack(first!, ...rest));
}
const handle = glyph.handle('wrapped lines', ThreeConfig);
/** Which font a glyph's font handle is, learned from a text that has only that font. */
const nameOf = new Map<number, FaceName>();
for (const name of names) {
  const object = handle.createText({ font: stacks.get(name)!, text: ' ' });
  const view = object.glyphs();
  nameOf.set(view.fontHandles[view.glyphFontSlots[0]!]!, name);
  object.dispose();
}

const SCRIPTS = ['Latn', 'Grek', 'Cyrl', 'Arab', 'Deva', 'Beng', 'Hira', 'Kana', 'Hani', 'Hang'] as const;
const scriptOf = SCRIPTS.map(
  (tag) => [tag, new RegExp(`\\p{sc=${tag}}`, 'u'), new RegExp(`\\p{scx=${tag}}`, 'u')] as const,
);
const generic = /^[\p{scx=Zyyy}\p{scx=Zinh}]$/u;
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** The script of every UTF-16 unit: UAX #24, by grapheme; common ones follow what is before them, else what is after. */
function scriptsOf(text: string): string[] {
  const units: string[] = [];
  const clusters = [...graphemes.segment(text)].map(({ segment, index }) => {
    const characters = [...segment];
    const own = characters.map((c) => scriptOf.find(([, is]) => is.test(c))?.[0]).find((tag) => tag !== undefined);
    const accepts = (tag: string): boolean =>
      characters.every((c) => generic.test(c) || scriptOf.some(([other, , may]) => other === tag && may.test(c)));
    return { index, length: segment.length, script: own, accepts };
  });
  for (const order of [clusters, clusters.toReversed()]) {
    let context: string | undefined;
    const own = order.map(({ script }) => script);
    for (const [at, cluster] of order.entries()) {
      if (own[at] !== undefined) context = own[at];
      else if (context !== undefined && cluster.accepts(context)) cluster.script = context as (typeof SCRIPTS)[number];
    }
  }
  for (const { index, length, script } of clusters)
    units.fill(script ?? 'Zyyy', (units.length = index + length) - length);
  return units;
}

/** White space a line may break at, which a no-break space is not. */
const BREAKING_SPACE = /[^\S\u00a0\u202f]/u;
const HARD_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/u;

const inRun = (run: Piece, unit: number): boolean => unit >= run.start && unit < run.end;

let laidOut = 0;
/** A copy of the engine's answer with one planted fault. */
function plant(view: GlyphLayoutInspection): GlyphLayoutInspection {
  laidOut += 1;
  if (options.plant === undefined || laidOut % 10 !== 0) return view;
  const last = view.glyphCount - 1;
  if (options.plant === 'glyphs') view.glyphIds[last]! += 1;
  else if (options.plant === 'advances') view.glyphAdvances[0]! += 0.05;
  else if (options.plant === 'places') view.y[last]! += 0.05;
  else if (options.plant === 'letter') {
    // One letter of a right-to-left run is a tenth of its size beside its place.
    const letter = view.glyphBidiLevels.findIndex((level, index) => index > 0 && level % 2 === 1);
    if (letter !== -1) view.x[letter]! += view.glyphFontSizes[letter]! / 10;
  } else if (options.plant === 'column') view.x[0]! -= 1000;
  else if (options.plant === 'text') view.lineTextStarts[view.lineCount - 1]! += 1;
  else throw new Error(`no planted fault ${options.plant}`);
  return view;
}

const lay = (item: Case, wrap: Case['wrap'] | 'none') =>
  handle.createText({
    font: stacks.get(item.font)!,
    text: item.text,
    style: {
      fontSize: SIZE,
      direction: item.direction,
      ...(item.language === undefined ? {} : { language: item.language }),
    },
    layout: { wrap },
    constraints: { width: { mode: 'exact', size: item.width } },
  });

/** The characters the shaper parts from what is before them only by shaping again, with the text in one line. */
function unsafePlaces(item: Case): ReadonlySet<number> {
  const object = lay(item, 'none');
  const view = object.glyphs();
  object.dispose();
  return new Set(
    Array.from(view.clusters).filter((_, index) => (view.glyphFlags[index]! & glyphFlags.unsafeToBreak) !== 0),
  );
}

function layout(item: Case): { readonly lines: readonly Line[]; readonly faults: Fault[] } {
  const object = lay(item, item.wrap);
  const view = plant(object.glyphs());
  object.dispose();
  const scripts = scriptsOf(item.text);
  const faults: Fault[] = [];
  const lines: Line[] = [];
  let covered = 0;
  let unsafe: ReadonlySet<number> | undefined;
  for (let row = 0; row < view.lineCount; row += 1) {
    const [start, end] = [view.lineTextStarts[row]!, view.lineTextEnds[row]!];
    const [from, count] = [view.lineGlyphStarts[row]!, view.lineGlyphCounts[row]!];
    const text = item.text.slice(start, end);
    if (/\S/u.test(item.text.slice(covered, start)) || start < covered) {
      faults.push({
        kind: 'text',
        line: text,
        detail: `the line starts at ${String(start)}, the one before ends at ${String(covered)}`,
      });
    }
    covered = end;
    const drawn = Array.from({ length: count }, (_, at) => from + at);
    const logical = drawn.toSorted((a, b) => view.clusters[a]! - view.clusters[b]!);
    // The level and the font of a character are those of the glyph that holds it, or of its neighbour when none does.
    const runs: Piece[] = [];
    let at = 0;
    for (let unit = start; unit < end; unit += 1) {
      if (HARD_BREAK.test(item.text[unit]!) || logical.length === 0) continue;
      while (at + 1 < logical.length && view.clusters[logical[at + 1]!]! <= unit) at += 1;
      const [level, slot] = [view.glyphBidiLevels[logical[at]!]!, view.glyphFontSlots[logical[at]!]!];
      const last = runs.at(-1);
      if (last?.end === unit && last.level === level && last.slot === slot && last.script === scripts[unit])
        last.end += 1;
      else runs.push({ start: unit, end: unit + 1, level, slot, script: scripts[unit]! });
    }
    // UAX #9 L2: from the highest level to the lowest odd one, reverse every sequence at that level or above.
    for (let level = Math.max(0, ...runs.map((run) => run.level)); level > 0; level -= 1) {
      for (let first = 0; first < runs.length; first += 1) {
        if (runs[first]!.level < level) continue;
        let last = first;
        while (last + 1 < runs.length && runs[last + 1]!.level >= level) last += 1;
        runs.splice(first, last - first + 1, ...runs.slice(first, last + 1).toReversed());
        first = last;
      }
    }
    const shape = (run: Piece): Run => {
      // Only Arabic letters look at the text around a run, and a space stops them.
      const joins = run.script === 'Arab';
      const before = joins ? item.text.slice(Math.max(start, run.start - 5), run.start) : '';
      const after = joins ? item.text.slice(run.end, Math.min(end, run.end + 5)) : '';
      return {
        key: JSON.stringify([
          nameOf.get(view.fontHandles[run.slot]!)!,
          run.script,
          run.level % 2 === 1 ? 'rtl' : 'ltr',
          item.language ?? '',
          /\s$/u.test(before) ? '' : before,
          /^\s/u.test(after) ? '' : after,
        ]),
        text: item.text.slice(run.start, run.end),
        without: 0,
      };
    };
    // A deliberate difference, not a fault: HarfBuzz numbers syllables 1 to 15 and starts over, and draws no dotted
    // circle for a mark without a letter exactly 15 syllables after the last such one. Every such mark must have one.
    const apart = (): readonly Run[] | undefined => {
      if (!runs.some((run) => run.script === 'Deva' || run.script === 'Beng')) return undefined;
      if (runs.some((run) => run.level % 2 === 1)) return undefined;
      return runs.flatMap((run) =>
        Array.from(item.text.slice(run.start, run.end).matchAll(/\s+|\S+/gu), ({ 0: part, index }) =>
          shape({ ...run, start: run.start + index, end: run.start + index + part.length }),
        ),
      );
    };
    // Known fault `unsafe-line-end`: the glyphs the line would have if the next word were still on it. This one stays on
    // purpose: Chrome 159 draws the same. Only the flat engine is to follow HarfBuzz here.
    const unbroken = (): readonly Run[] | undefined => {
      // In a right-to-left paragraph the spaces at the end are a run of their own, on the other side.
      const last = word ?? runs.find((run) => run.end === end);
      const next = /^\S+/u.exec(item.text.slice(end))?.[0];
      if (last === undefined || last.level % 2 === 1 || next === undefined) return undefined;
      const first = logical.filter((index) => inRun(last, view.clusters[index]!)).length;
      return runs.map((run) => (run === last ? { ...shape({ ...run, end: end + next.length }), first } : shape(run)));
    };
    // At the end of a line the bidi algorithm moves spaces to the side of the paragraph, after shaping. They may have
    // been shaped with the word before them, which can kern with a space.
    const hung = runs.find(
      (run) => run.end === end && run.start > start && /^\s+$/u.test(item.text.slice(run.start, run.end)),
    );
    const word = runs.find((run) => run.end === hung?.start);
    lines.push({
      text,
      readings: [
        runs.map(shape),
        ...(hung === undefined || word === undefined
          ? []
          : [
              runs.map((run) =>
                run === word ? { ...shape({ ...word, end: hung.end }), without: hung.end - hung.start } : shape(run),
              ),
            ]),
      ],
      apart: apart(),
      unbroken: unbroken(),
      ids: drawn.map((index) => view.glyphIds[index]!),
      x: drawn.map((index) => view.x[index]!),
      y: drawn.map((index) => view.y[index]!),
      advances: drawn.map((index) => view.glyphAdvances[index]!),
      hanging: drawn.map((index) => view.clusters[index]! >= start + text.trimEnd().length),
      baseline: view.lineBaselines[row]!,
    });
    // Only a single grapheme may be wider than its column: a word too long for its line breaks between any two.
    const content = text.trim();
    const clusters = new Set(logical.map((index) => view.clusters[index]!));
    const lead = start + text.length - text.trimStart().length;
    const breaks = [...graphemes.segment(content)].filter(
      (group) =>
        group.index > 0 &&
        clusters.has(lead + group.index) &&
        !/^[\s\p{M}\p{Default_Ignorable_Code_Point}]/u.test(group.segment) &&
        !/\p{Default_Ignorable_Code_Point}$/u.test(content.slice(0, group.index)),
    );
    if (BREAKING_SPACE.test(content) || breaks.length > 0) {
      const outside = drawn.filter(
        (index) =>
          // A space that hangs is allowed outside, also where the font has none and draws a box.
          view.clusters[index]! < start + text.trimEnd().length &&
          view.glyphInkWidths[index]! > 0 &&
          (view.x[index]! < -COLUMN_ROUNDING ||
            view.x[index]! + view.glyphAdvances[index]! > item.width + COLUMN_ROUNDING),
      );
      if (outside.length > 0) {
        // Known fault `kerned-word-never-breaks`: no break where shaping reaches across. The engine takes these places from
        // the text in one piece, not from the line it shaped again.
        const parted = (unsafe ??= unsafePlaces(item));
        const open = breaks.some((group) => !parted.has(lead + group.index));
        if (!strict && !open && !BREAKING_SPACE.test(content)) {
          knownWords += 1;
          continue;
        }
        // Known fault `rtl-space-break`: a line with right-to-left letters, or of a right-to-left paragraph, does not break
        // at a space when the shaper calls the word after it unsafe to part from it. Any other line breaks there.
        const spaces = Array.from(content.matchAll(/\s+/gu));
        const refused =
          !strict &&
          (item.direction !== 'ltr' || /[\p{sc=Arab}\p{sc=Hebr}]/u.test(item.text)) &&
          /\s/u.test(content) &&
          spaces.every((space) => parted.has(lead + space.index + space[0].length));
        if (refused) {
          knownSpaces += 1;
          continue;
        }
        // Known fault `fixed-space-break`: the same in any line, behind a space of a fixed width.
        const fixed = spaces.every(
          (space) =>
            /[\u2002-\u2006\u2008-\u200a\u205f]$/u.test(space[0]) && parted.has(lead + space.index + space[0].length),
        );
        if (!strict && !open && fixed) {
          knownFixed += 1;
          continue;
        }
        const worst = outside.map(
          (index) =>
            `${String(view.glyphIds[index])} at ${view.x[index]!.toFixed(2)}+${view.glyphAdvances[index]!.toFixed(2)}`,
        );
        faults.push({ kind: 'column', line: text, detail: `outside 0..${String(item.width)}: ${worst.join(', ')}` });
      }
    }
  }
  if (/\S/u.test(item.text.slice(covered))) {
    faults.push({ kind: 'text', line: '', detail: `no line holds the text from ${String(covered)}` });
  }
  return { lines, faults };
}

// --- HarfBuzz's side ---

const codePoints = (text: string): string => [...text].map((c) => c.codePointAt(0)!.toString(16)).join(',');
const shaped = new Map<string, Shaped>();
let processes = 0;

/** Shapes every run not yet known, with one process for each font, script, direction, language and context. */
function shapeAll(runs: Iterable<Run>): void {
  const groups = new Map<string, Set<string>>();
  for (const { key, text } of runs) {
    if (!shaped.has(key + text)) groups.set(key, (groups.get(key) ?? new Set()).add(text));
  }
  for (const [key, texts] of groups) {
    const [name, script, direction, language, before, after, features] = JSON.parse(key) as [
      FaceName,
      string,
      string,
      string,
      string,
      string,
      string | undefined,
    ];
    processes += 1;
    const output = execFileSync(
      'hb-shape',
      [
        ...[fontFile(name), '--no-glyph-names', '--no-clusters', `--direction=${direction}`, `--script=${script}`],
        `--language=${language === '' ? 'und' : language}`,
        ...(features === undefined ? [] : [`--features=${features}`]),
        ...(before === '' ? [] : [`--unicodes-before=${codePoints(before)}`]),
        ...(after === '' ? [] : [`--unicodes-after=${codePoints(after)}`]),
        '--text-file=-',
      ],
      { input: [...texts].join('\n'), encoding: 'utf8', maxBuffer: 1 << 28 },
    );
    const lines = output.trimEnd().split('\n');
    if (lines.length !== texts.size)
      throw new Error(`hb-shape answered ${String(lines.length)} of ${String(texts.size)}`);
    for (const [at, text] of [...texts].entries()) {
      const body = lines[at]!.slice(1, -1);
      const glyphs =
        body === ''
          ? []
          : body.split('|').map((entry) => {
              const match = /^(\d+)(?:@(-?\d+),(-?\d+))?\+(-?\d+)$/u.exec(entry);
              if (match === null) throw new Error(`hb-shape said ${entry}`);
              return [Number(match[1]), Number(match[4]), Number(match[2] ?? 0), Number(match[3] ?? 0)] as const;
            });
      shaped.set(key + text, glyphs);
    }
  }
}

function compare(line: Line): Fault | undefined {
  const [first, ...others] = line.readings;
  const fault = compareReading(line, first!);
  if (fault === undefined || others.some((runs) => compareReading(line, runs) === undefined)) return undefined;
  if (fault.kind === 'glyphs' && line.apart !== undefined && compareReading(line, line.apart) === undefined) {
    moreCircles += 1;
    return undefined;
  }
  const known = !strict && fault.kind === 'glyphs' && line.unbroken !== undefined;
  if (!known || compareReading(line, line.unbroken) !== undefined) return fault;
  knownEdges += 1;
  return undefined;
}

function compareReading(line: Line, runs: readonly Run[]): Fault | undefined {
  const expected = runs.flatMap(({ key, text, without, first }) => {
    const [name, , direction] = JSON.parse(key) as [FaceName, string, string];
    const scale = SIZE / unitsPerEm.get(name)!;
    const all = shaped.get(key + text)!;
    const kept = direction === 'rtl' ? all.slice(without) : all.slice(0, first ?? all.length - without);
    return kept.map(([id, advance, dx, dy]) => ({
      id,
      advance: advance * scale,
      dx: dx * scale,
      dy: dy * scale,
    }));
  });
  const ids = expected.map(({ id }) => id);
  if (String(ids) !== String(line.ids)) {
    return { kind: 'glyphs', line: line.text, detail: `drawn ${line.ids.join()} — HarfBuzz ${ids.join()}` };
  }
  // The pen starts where the first glyph that shows puts it.
  const first = line.hanging.indexOf(false);
  let pen = 0;
  if (first !== -1) {
    pen = line.x[first]! - expected[first]!.dx;
    for (let at = 0; at < first; at += 1) pen -= line.advances[at]!;
  }
  for (const [at, { id, advance, dx, dy }] of expected.entries()) {
    const what = `glyph ${String(id)} (${String(at)})`;
    if (line.hanging[at] === true) {
      pen += line.advances[at]!;
      continue;
    }
    if (Math.abs(advance - line.advances[at]!) > PLACE_ROUNDING) {
      const detail = `${what}: ${line.advances[at]!.toFixed(3)} — HarfBuzz ${advance.toFixed(3)}`;
      return { kind: 'advances', line: line.text, detail };
    }
    const [x, y] = [pen + dx, line.baseline - dy];
    if (Math.abs(x - line.x[at]!) > PLACE_ROUNDING || Math.abs(y - line.y[at]!) > PLACE_ROUNDING) {
      const is = `${line.x[at]!.toFixed(3)},${line.y[at]!.toFixed(3)}`;
      return { kind: 'places', line: line.text, detail: `${what} at ${is} — HarfBuzz ${x.toFixed(3)},${y.toFixed(3)}` };
    }
    pen += advance;
  }
  return undefined;
}

function check(cases: readonly Case[]): {
  readonly lines: number;
  readonly glyphs: number;
  readonly faults: (Fault & { item: Case })[];
} {
  const layouts = cases.map((item) => ({ item, ...layout(item) }));
  shapeAll(
    layouts.flatMap(({ lines }) =>
      lines.flatMap(({ readings, unbroken, apart }) => [...readings.flat(), ...(unbroken ?? []), ...(apart ?? [])]),
    ),
  );
  const faults = layouts.flatMap(({ item, lines, faults: own }) => {
    const found = lines.map(compare).filter((fault) => fault !== undefined);
    return [...own, ...found].map((fault) => ({ ...fault, item }));
  });
  const lines = layouts.flatMap((entry) => entry.lines);
  return { lines: lines.length, glyphs: lines.reduce((sum, { ids }) => sum + ids.length, 0), faults };
}

/** Takes graphemes away while the same kind of fault stays, so that what is printed is small. */
function reduce(fault: Fault & { item: Case }): Fault & { item: Case } {
  let best = fault;
  for (let size = Math.ceil(best.item.text.length / 2); size >= 1; ) {
    const parts = [...graphemes.segment(best.item.text)].map(({ segment }) => segment);
    let smaller: typeof best | undefined;
    for (let at = 0; at < parts.length && smaller === undefined; at += 1) {
      const text = [...parts.slice(0, at), ...parts.slice(at + size)].join('');
      if (text === '' || text === best.item.text) continue;
      smaller = check([{ ...best.item, text }]).faults.find(({ kind }) => kind === fault.kind);
    }
    if (smaller !== undefined) best = smaller;
    else size = size === 1 ? 0 : Math.floor(size / 2);
  }
  return best;
}

// --- The texts ---

let state = Number(options.seed) >>> 0;
function random(below: number): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let mixed = Math.imul(state ^ (state >>> 15), state | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
}
const pick = <Value,>(values: readonly Value[]): Value => values[random(values.length)]!;

/** Two marks without a letter, 13 to 17 syllables apart. */
function* circles(font: string, mark: string, letter: string): Generator<Case> {
  for (let between = 11; between <= 15; between += 1) {
    yield {
      font,
      text: `${mark}${letter.repeat(between)} ${mark}`,
      width: 1000,
      direction: 'ltr',
      wrap: 'word',
      language: undefined,
    };
  }
}

/** Right-to-left paragraphs of one word per line: by the width, or because every word ends its paragraph. */
function* columns(font: string, scripts: readonly Script[]): Generator<Case> {
  const words = [...scripts.flatMap((script) => [...WORDS[script]]), '12', '(b)'];
  for (let index = 0; index < Number(options.texts); index += 1) {
    const breaks = pick([[' '], ['\n'], [' ', '\n', ' \n', '  ']] as const);
    let text = pick(words);
    for (let count = 1 + random(5); count > 0; count -= 1) text += pick(breaks) + pick(words);
    for (const wrap of ['word', 'character'] as const)
      yield { font, text, width: 8 + random(120) / 4, direction: 'rtl', wrap, language: undefined };
  }
}

function* generate(font: string, scripts: readonly Script[]): Generator<Case> {
  const widths = Number(options.widths);
  for (let index = 0; index < Number(options.texts); index += 1) {
    const words = Array.from({ length: 1 + random(6) }, () => pick(WORDS[pick(scripts)]));
    let text = words[0]!;
    // The baked Bengali font has no other space than U+0020.
    const spaces = font === 'noto-sans-bengali' ? [] : ['\u00a0', '\u3000', '\u2009'];
    for (const word of words.slice(1)) text += pick([' ', ' ', ' ', ' ', '  ', '\n', ' \n', '', ...spaces]) + word;
    text += pick(['', '', '', ' ', '\n', ' \n']);
    const script = pick(scripts);
    const base = {
      font,
      text,
      direction: pick(['ltr', 'rtl', 'auto'] as const),
      wrap: pick(['word', 'word', 'character'] as const),
      language: random(3) === 0 ? pick(LANGUAGES[script] ?? ['en']) : undefined,
    };
    // Widths of whole and part pixels, up to about the width of the text on one line.
    for (let at = 0; at < widths; at += 1) yield { ...base, width: 8 + random(Math.max(1, text.length * 9 * 4)) / 4 };
  }
}

const quote = (text: string): string =>
  JSON.stringify(text).replaceAll(
    /\p{Default_Ignorable_Code_Point}|\p{Script=Inherited}/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const describe = ({ item, kind, line, detail }: Fault & { item: Case }): string =>
  `     ${kind}: ${quote(item.text)}, ${item.font}, width ${String(item.width)}, ${item.direction}, wrap ${item.wrap}${item.language === undefined ? '' : `, ${item.language}`}\n` +
  `       line ${quote(line)}: ${detail}`;

process.stdout.write(
  `${execFileSync('hb-shape', ['--version'], { encoding: 'utf8' }).split('\n')[0]!}, seed ${options.seed}\n`,
);
let failed = false;
const sets: [name: string, cases: Case[]][] =
  options.text === undefined
    ? [
        ...names.map((name): [string, Case[]] => [name, [...generate(name, FONTS[name])]]),
        ['amiri, columns', [...columns('amiri', ['arabic', 'latin'])]],
        ['inter, columns', [...columns('inter', ['latin'])]],
        ['noto-sans-devanagari, marks', [...circles('noto-sans-devanagari', '\u0947', 'क')]],
        ...(names.includes('noto-sans-bengali')
          ? [['noto-sans-bengali, marks', [...circles('noto-sans-bengali', '\u09c0', 'ক')]] satisfies [string, Case[]]]
          : []),
        [
          MIXED,
          [
            ...generate(
              MIXED,
              (Object.keys(WORDS) as Script[]).filter((s) => s !== 'bengali' || names.includes('noto-sans-bengali')),
            ),
          ],
        ],
      ]
    : [
        [
          options.font ?? MIXED,
          [
            {
              font: options.font ?? MIXED,
              text: JSON.parse(`"${options.text}"`) as string,
              width: Number(options.width ?? 100),
              direction: options.direction as Case['direction'],
              wrap: options.wrap as Case['wrap'],
              language: options.language,
            },
          ],
        ],
      ];
for (const [name, cases] of sets) {
  if (options.only !== undefined && !name.includes(options.only)) continue;
  const { lines, glyphs, faults } = check(cases);
  const kinds = Map.groupBy(faults, ({ kind }) => kind);
  const counts = [...kinds].map(([kind, found]) => `${String(found.length)} ${kind}`).join(', ');
  process.stdout.write(
    `${faults.length === 0 ? 'ok  ' : 'FAIL'} ${name}: ${String(cases.length)} layouts, ${String(lines)} lines, ${String(glyphs)} glyphs; ${counts === '' ? 'no difference' : counts}\n`,
  );
  failed ||= faults.length > 0;
  for (const found of kinds.values()) {
    const reduced = new Map<string, string>();
    for (const fault of found.toSorted((a, b) => a.item.text.length - b.item.text.length)) {
      if (reduced.size >= Number(options.show)) break;
      const small = options.text === undefined ? reduce(fault) : fault;
      reduced.set(small.line, describe(small));
    }
    process.stdout.write(`${[...reduced.values()].join('\n')}\n`);
  }
}
process.stdout.write(`${String(shaped.size)} runs shaped by HarfBuzz in ${String(processes)} processes\n`);
handle.dispose();
if (knownFixed > 0) {
  process.stdout.write(
    `known fault fixed-space-break, ${String(knownFixed)} times: a line did not break behind a space of a fixed width, because shaping reaches across it\n`,
  );
}
if (knownSpaces > 0) {
  process.stdout.write(
    `known fault rtl-space-break, ${String(knownSpaces)} times: a right-to-left line did not break at its space and left the column\n`,
  );
}
if (knownWords > 0) {
  process.stdout.write(
    `known fault kerned-word-never-breaks, ${String(knownWords)} times: a word left the column, because shaping reaches across every place in it\n`,
  );
}
if (moreCircles > 0) {
  process.stdout.write(
    `deliberate difference, ${String(moreCircles)} times: a dotted circle that HarfBuzz forgets at the 15th syllable\n`,
  );
}
if (knownEdges > 0) {
  process.stdout.write(
    `known fault unsafe-line-end, ${String(knownEdges)} times: the end of a line kept the glyphs it had beside the next word\n`,
  );
}
process.exitCode = failed ? 1 : 0;
