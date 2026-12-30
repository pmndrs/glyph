import { n, pick, type IslandData } from './kinds.js';

export const editing: IslandData = {
  slug: 'editing',
  title: 'Editing',
  about: 'Use layout queries to draw carets and selections, hit-test text, and apply edits from browser input.',
  drawing: 'stair',
  exhibits: [
    {
      slug: 'caret',
      title: 'Caret',
      summary: 'Use `caret()` to find the rectangle for a text offset and affinity.',
      use: 'Drawing a caret, or moving a camera to one.',
      note: 'At the seam of two directions there are two places. The other is secondary.',
      params: [n('at', 4, 0, 13, 1)],
      code: `<Text ref={line} font={serif} style={{ fontSize: 2.2 }}>
  Type standing
</Text>
const { rect } = line.caret({
  offset: $at,
  affinity: 'downstream',
});
<Shape
  path={path((pen) => pen.rect(rect.x, rect.y, 0.1, rect.height))}
  fill={gold}
  opacity={Math.sin(time * 6) > -0.3 ? 1 : 0}
/>`,
      covers: '',
    },
    {
      slug: 'hit-test',
      title: 'Hit test',
      summary: 'Use `hitTest()` to turn a paragraph-local point into a caret offset and affinity.',
      use: 'Clicks, taps and drags on text at any angle in the scene.',
      note: 'The point may fall between lines or outside. The nearest stop is still found.',
      params: [],
      show: /\.hitTest\(|\.caret\(/gu,
      code: `<Text
  ref={page}
  font={serif}
  constraints={{ width: { mode: 'exact', size: 13 } }}
  style={{ fontSize: 1.5, lineHeight: 1.35 }}
>
  Point anywhere on these lines
</Text>
const spot = page.hitTest(pointer);
const { rect } = page.caret(spot);
<Shape
  path={path((pen) => pen.rect(rect.x, rect.y, 0.1, rect.height))}
  fill={gold}
/>
<Text position={[0, -7, 0]} style={{ fontSize: 0.8, color: silver }}>
  {'offset ' + spot.offset + ', ' + spot.affinity}
</Text>`,
      covers: '',
    },
    {
      slug: 'selection',
      title: 'Selection',
      summary: 'Use `rangeRects()` to draw a selection across line breaks and changes in reading direction.',
      use: 'Highlights, search results, comments.',
      note: 'One range gives several boxes where lines break or direction turns.',
      params: [n('from', 6, 0, 30, 1), n('to', 24, 0, 40, 1)],
      show: /rangeRects|const (?:from|to)\b/gu,
      code: `<Text
  ref={page}
  font={serif}
  constraints={{ width: { mode: 'exact', size: 13 } }}
  style={{ fontSize: 1.5, lineHeight: 1.35 }}
>
  A selection is a few boxes and no more
</Text>
const from = Math.min($from, $to);
const to = Math.max($from, $to);
const around = (box) =>
  path((pen) => pen.rect(box.x, box.y, box.width, box.height));
{page.rangeRects(from, to).map((box) => (
  <Shape
    path={around(box)}
    fill={gold}
    fillOpacity={0.35}
  />
))}`,
      covers: '',
    },
    {
      slug: 'units',
      title: 'Units',
      summary: 'Use `boundary()` to find the source range of a grapheme, word, sentence, or line.',
      use: 'Double-click to select a word, triple-click for a sentence.',
      note: 'Rules come from Unicode, so an emoji family is one letter.',
      params: [pick('unit', 'word', 'grapheme', 'word', 'sentence', 'line'), n('at', 11, 0, 30, 1)],
      show: /\.boundary\(/gu,
      code: `<Text
  ref={page}
  font={serif}
  constraints={{ width: { mode: 'exact', size: 13 } }}
  style={{ fontSize: 1.5, lineHeight: 1.35 }}
>
  Words end. Sentences do too.
</Text>
const { start, end } = page.boundary(
  { offset: Math.min($at, 28), affinity: 'downstream' },
  '$unit',
);
{page.rangeRects(start, end).map((box) => (
  <Shape
    path={path((pen) => pen.rect(box.x, box.y, box.width, box.height))}
    fill={gold}
    fillOpacity={0.35}
  />
))}`,
      covers: '',
    },
    {
      slug: 'move',
      title: 'Move',
      summary:
        'Use `move()` to step a caret by grapheme, word, or line. Choose visual or logical movement for horizontal steps.',
      use: 'Keyboard movement in an editor.',
      note: 'Pass goalX back when moving up or down, so the column survives a short line.',
      params: [n('steps', 3, 0, 5, 1), pick('unit', 'word', 'grapheme', 'word')],
      code: `<Text ref={line} font={serif} style={{ fontSize: 1.7 }}>
  one two three four
</Text>
const start = { offset: 0, affinity: 'downstream' };
const stops = Array.from({ length: $steps }).reduce(
  (all) => [
    ...all,
    line.move(all.at(-1), 'forward', '$unit').position,
  ],
  [start],
);
{stops.map((stop) => line.caret(stop).rect).map((rect) => (
  <Shape
    path={path((pen) => pen.rect(rect.x, rect.y, 0.08, rect.height))}
    fill={gold}
  />
))}`,
      covers: '',
    },
    {
      slug: 'replace',
      title: 'Replace',
      summary: 'Use `replace()` to edit a source range. The start offset is included and the end offset is excluded.',
      use: 'Every keystroke in an editor.',
      note: 'Spans outside the range stay where they were.',
      params: [n('from', 0, 0, 5, 1), pick('insert', 'Live', 'Live', 'Fast', 'Any')],
      code: `text.replace($from, 5, '$insert');`,
      demo: `const before = 'Quick text';
<Text font={serif} style={{ fontSize: 1.8, color: silver, opacity: 0.6 }}>{before}</Text>
<Text font={serif} position={[0, -3.4, 0]} style={{ fontSize: 2.4 }}>{before.slice(0, $from) + '$insert' + before.slice(5)}</Text>`,
      covers: '',
    },
    {
      slug: 'offsets',
      title: 'Bad offsets',
      summary: 'Pass UTF-16 offsets at grapheme boundaries. An invalid offset throws `TextOffsetError`.',
      use: 'Finding out why a caret jumped.',
      note: 'Nothing is moved for you. The error carries before and after.',
      params: [n('at', 40, 0, 60, 1)],
      code: `<Text ref={line} font={serif} style={{ fontSize: 2 }}>
  Eleven long
</Text>
const said = attempt(() =>
  line.caret({ offset: $at, affinity: 'downstream' }),
);
<Text
  position={[0, -4, 0]}
  constraints={{ width: { mode: 'exact', size: 14 } }}
  style={{ fontSize: 0.8, color: gold }}
>
  {said ?? 'That offset is fine.'}
</Text>`,
      covers: '#TextOffsetError three#TextOffsetError three/typegpu#TextOffsetError',
    },
    {
      slug: 'split-caret',
      title: 'Split caret',
      summary: 'At a change in reading direction, `caret()` can return a second rectangle for the same offset.',
      use: 'Editors that take Arabic or Hebrew beside English.',
      note: 'Draw the second one fainter. With downstream, rect stands beside the letter that follows.',
      params: [n('at', 6, 0, 17, 1)],
      show: /secondary|\.caret\(/gu,
      code: `<Text
  ref={line}
  font={createFontStack(serif, arabic)}
  position={[0, -1.6, 0]}
  style={{ fontSize: 2 }}
>
  Glyph مدينة type
</Text>
const caret = line.caret({
  offset: $at,
  affinity: 'downstream',
});
const halves = [caret.secondary ?? caret.rect, caret.rect];
{halves.map((box, i) => (
  <Shape
    key={i}
    path={path((pen) => pen.rect(box.x, box.y, 0.12, box.height))}
    position={[0, -1.6, 0]}
    fill={i ? gold : pink}
  />
))}`,
      covers: '',
    },
    {
      slug: 'field',
      title: 'Text field',
      summary: 'Receive browser input in a textarea and use Glyph’s caret and selection geometry to draw the field.',
      use: 'A field you can type in, with phones, paste and undo working.',
      note: 'Glyph has no field of its own. It answers where things are, and the browser does the rest.',
      params: [],
      show: /selectionchange|\.caret\(|hitTest|text\.text/gu,
      code: `input.addEventListener('input', () => {
  text.text = input.value;
});

document.addEventListener('selectionchange', () => {
  const offset = input.selectionEnd;
  const { rect } = text.caret({
    offset,
    affinity: 'downstream',
  });
  caret.position.set(rect.x, -rect.y, 0);
});

function press(x, y) {
  const { offset } = text.hitTest({ x, y });
  input.focus();
  input.setSelectionRange(offset, offset);
}`,
      demo: `const beat = time % 9;
const first = 'Type here';
const last = 'Type anything';
const typed = beat < 3 ? first.slice(0, Math.floor(beat * 6))
  : beat < 4.6 ? first
  : last.slice(0, 5 + Math.floor((beat - 4.6) * 7));
<Text ref={field} font={serif} position={[0, -2, 0]} style={{ fontSize: 2.1 }}>{typed || ' '}</Text>
const { rect } = field.caret({ offset: typed.length, affinity: 'downstream' });
const picked = beat > 3.6 && beat < 4.6 ? Math.min(4, Math.floor((beat - 3.6) * 7)) : 0;
{(picked > 0 ? field.rangeRects(9 - picked, 9) : []).map((box, i) => (
  <Shape key={i} path={path((pen) => pen.rect(box.x, box.y, box.width, box.height))} position={[0, -2, 0]} fill={gold} fillOpacity={0.35} />
))}
<Shape path={path((pen) => pen.rect(typed === '' ? 0 : rect.x, rect.y, 0.11, rect.height))} position={[0, -2, 0]} fill={gold} fillOpacity={picked > 0 ? 0 : (beat > 2 && beat < 3.6) || beat > 6.4 ? (Math.sin(time * 6) > -0.2 ? 1 : 0) : 1} />
<Shape path={path('M0 0H14')} position={[0, -5.4, 0]} fill={null} stroke={silver} strokeWidth={0.05} />`,
      covers: '',
    },
    {
      slug: 'input-methods',
      title: 'Input methods',
      summary: 'Update the active composition range with `replace()` to show IME text while the user is composing it.',
      use: 'Japanese, Chinese and Korean, and accents typed with a dead key.',
      note: 'Keep the range being written. Each update replaces all of it, not the last letter.',
      params: [],
      show: /replace|rangeRects|data\.length|compositionend/gu,
      code: `let from = 0;
let to = 0;

input.addEventListener('compositionstart', () => {
  from = to = input.selectionStart;
});

input.addEventListener('compositionupdate', (event) => {
  text.replace(from, to, event.data);
  to = from + event.data.length;
  underline(text.rangeRects(from, to));
});

input.addEventListener('compositionend', () => {
  underline([]);
});`,
      demo: `const steps = ['', 'と', 'とう', 'とうき', 'とうきょ', 'とうきょう', 'とうきょう', '東京', '東京', '東京', '東京', '東京'];
const step = Math.floor(time * 2.2) % steps.length;
const start = '今日は';
const writing = steps[step];
<Text ref={line} font={japanese} position={[0, -2, 0]} style={{ fontSize: 1.7, language: 'ja' }}>{start + writing}</Text>
const end = start.length + writing.length;
const open = step > 0 && step < 9;
{(open ? line.rangeRects(start.length, end) : []).map((box, i) => (
  <Shape key={i} path={path((pen) => pen.rect(box.x + 0.06, box.y + box.height + 0.1, box.width - 0.12, step > 6 ? 0.2 : 0.08))} position={[0, -2, 0]} fill={gold} />
))}
const { rect } = line.caret({ offset: end, affinity: 'downstream' });
<Shape path={path((pen) => pen.rect(rect.x, rect.y, 0.1, rect.height))} position={[0, -2, 0]} fill={white} fillOpacity={open || Math.sin(time * 6) > -0.2 ? 1 : 0} />`,
      covers: '',
    },
  ],
};
