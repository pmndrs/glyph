import { n, pick, type IslandData } from './kinds.js';

export const anatomy: IslandData = {
  slug: 'anatomy',
  title: 'Anatomy',
  about: 'Read paragraph measurements, line metrics, glyph positions, and outlines for layout tools and effects.',
  drawing: 'dome',
  exhibits: [
    {
      slug: 'outline',
      title: 'Outline',
      summary: 'Use `outlineAt()` to read a glyph’s line and curve segments from a font baked with outlines.',
      use: 'Extrusion, colliders, lettering that draws itself.',
      note: 'Bake the font with --outlines, or outlineAt() has nothing to read.',
      params: [
        pick('letter', 'g', 'g', 'R', '&', 'a', 'Q', 'S', '8'),
        n('trace', 1, 0, 1, 0.01),
        n('weight', 0.12, 0.02, 0.6, 0.01),
      ],
      show: /outlineAt|quadTo/gu,
      code: `const sign = '$letter';
const weight = $weight;
const drawn = $trace;

<Text ref={text} font={serif} style={{ fontSize: 9 }} visible={false}>
  {sign}
</Text>
const curves = text.glyphs().outlineAt(0).flat();
const letter = path((pen) => curves.forEach(([x0, y0, cx, cy, x, y]) =>
  pen.moveTo(x0 * 9, y0 * 9).quadTo(cx * 9, cy * 9, x * 9, y * 9)));

<Shape
  path={letter}
  position={[4, -6.6, 0]}
  fill={null}
  stroke={white}
  strokeWidth={weight}
  strokeCap="round"
  strokeEnd={drawn}
/>
{curves.map(([, , cx, cy], i) => (
  <Shape
    key={i}
    path={path((pen) => pen.ellipse(0, 0, 0.09))}
    position={[4 + cx * 9, -6.6 - cy * 9, 0]}
    fill={gold}
  />
))}`,
      covers: '',
    },
    {
      slug: 'measure',
      title: 'Measure',
      summary: 'Use `measure()` to read a paragraph’s width, height, and line count before it draws.',
      use: 'Fitting a panel to its label, stacking paragraphs.',
      note: 'It never waits for a frame, and asking again costs nothing until something changes.',
      params: [n('size', 2.6, 0.8, 3.4)],
      show: /\.measure\(/gu,
      code: `<Text ref={text} font={serif} style={{ fontSize: $size }}>
  Measured
</Text>
const { width, height } = text.measure();
<Shape
  path={path((pen) => pen.rect(0, 0, width, height))}
  fill={null}
  stroke={gold}
  strokeWidth={0.05}
/>
<Text position={[0, -height - 0.6, 0]} style={{ fontSize: 0.8, color: silver }}>
  {width.toFixed(2) + ' by ' + height.toFixed(2)}
</Text>`,
      covers: '',
    },
    {
      slug: 'lines',
      title: 'Lines',
      summary: 'Read `measure().lines` for baseline, ascent, and descent values that align other objects with text.',
      use: 'Ruling a page, or lining an icon up with the text beside it.',
      note: 'ascent and descent add up to the line height you set.',
      params: [n('leading', 1.5, 0.9, 2.2)],
      show: /\.lines\b/gu,
      code: `const leading = $leading;

<Text
  ref={text}
  font={serif}
  constraints={{ width: { mode: 'exact', size: 13 } }}
  style={{ fontSize: 1.6, lineHeight: leading }}
>
  Baselines carry the page from line to line
</Text>
{text.measure().lines.map((line, i) => (
  <Shape
    key={i}
    path={path('M0 0H13')}
    position={[0, -line.baseline, 0]}
    fill={null}
    stroke={gold}
    strokeWidth={0.04}
  />
))}`,
      covers: '',
    },
    {
      slug: 'glyphs',
      title: 'Glyphs',
      summary: 'Use `glyphs()` to read glyph positions, advances, and ink bounds from the laid-out paragraph.',
      use: 'Effects that follow the letters, or a layout of your own.',
      note: 'The advance is how far the pen moves. The ink is what you see. They differ.',
      params: [n('size', 3, 1.2, 3.6)],
      show: /\.glyphs\(/gu,
      code: `<Text ref={text} font={serif} style={{ fontSize: $size }}>
  Waffle
</Text>
const g = text.glyphs();
{Array.from(g.glyphIds).map((id, i) => (
  <Shape
    key={i}
    path={path((pen) => pen.rect(0, 0, g.glyphInkWidths[i], g.glyphInkHeights[i]))}
    position={[g.glyphInkX[i], -g.glyphInkY[i], 0]}
    fill={null}
    stroke={gold}
    strokeWidth={0.04}
  />
))}`,
      covers: '',
    },
    {
      slug: 'widths',
      title: 'Natural widths',
      summary: 'Read `minContentWidth` and `maxContentWidth` to size a container before assigning a paragraph width.',
      use: 'Flex and grid layouts that must know before they place.',
      note: 'The narrowest is the longest word. The widest is the longest unbroken line.',
      params: [n('size', 1.3, 0.6, 1.8)],
      show: /minContentWidth/gu,
      code: `<Text ref={text} font={serif} style={{ fontSize: $size }}>
  The longest word decides
</Text>
const { minContentWidth: least, maxContentWidth: most } = text.measure();
{[least, most].map((width, i) => (
  <Shape
    key={i}
    path={path('M0 -0.3V0.3M0 0H' + width + 'M' + width + ' -0.3V0.3')}
    position={[0, -3.4 - i * 1.6, 0]}
    fill={null}
    stroke={gold}
    strokeWidth={0.06}
  />
))}`,
      covers: '',
    },
    {
      slug: 'flags',
      title: 'Safe breaks',
      summary: 'Use `glyphFlags` to detect positions where breaking shaped text can require new shaping.',
      use: 'Tools that split or patch shaped text themselves.',
      note: 'Compare with produced first, to tell a no from a question never asked.',
      params: [],
      show: /glyphFlags(?!\.)|\bunsafe/gu,
      code: `<Text ref={text} font={arabic} style={{ fontSize: 2.6 }}>
  مدينة الحروف
</Text>
const g = text.glyphs();
const unsafe = glyphFlags.unsafeToBreak;
{Array.from(g.glyphFlags).map((flags, i) => (
  <Shape
    key={i}
    path={path((pen) => pen.ellipse(0, 0, 0.14))}
    position={[g.x[i], -5, 0]}
    fill={(flags & unsafe) !== 0 ? pink : lime}
  />
))}`,
      covers: '#glyphFlags',
    },
    {
      slug: 'borrow',
      title: 'Borrow',
      summary: 'Use `readGlyphs()` to inspect glyph data without copying it. The view is valid during the callback.',
      use: 'Reading long texts every frame.',
      note: 'What you are lent ends when your function returns. Copy what you keep.',
      params: [n('size', 1.7, 0.8, 2.2)],
      show: /readGlyphs/gu,
      code: `<Text
  ref={text}
  font={serif}
  constraints={{ width: { mode: 'exact', size: 13 } }}
  style={{ fontSize: $size }}
>
  Read in place, no copies made
</Text>
const count = text.readGlyphs((glyphs) => glyphs.glyphCount);
<Text position={[0, -6.4, 0]} style={{ fontSize: 1, color: gold }}>
  {count + ' glyphs read'}
</Text>`,
      covers: '',
    },
    {
      slug: 'on-layout',
      title: 'When it changes',
      summary: 'Use `onLayout` to update a panel or annotation from the text’s latest measurements before drawing.',
      use: 'Panels, underlines and arrows that must never be a frame behind.',
      note: 'Move and colour things in it. Changing any text’s words or size there throws.',
      params: [n('size', 2.4, 1, 3), n('edge', 0.4, 0, 1)],
      show: /onLayout|scale\.set|on-layout/gu,
      code: `const panel = new Shape({
  path: path((pen) => pen.rect(0, 0, 1, 1)),
  fill: gold,
  fillOpacity: 0.22,
});
panel.position.set(1 - $edge, -2 + $edge, 0);

const label = three.createText({
  font: serif,
  text: 'Fit',
  style: { fontSize: $size },
});
label.position.set(1, -2, 0);
label.onLayout = (_, { width, height }) => {
  panel.scale.set(width + $edge * 2, height + $edge * 2, 1);
};
scene.add(panel, label);

const words = ['Fit', 'Fitted', 'A better fit', 'Fits'];
function frame(time) {
  label.text = words[Math.floor(time) % 4];
}`,
      covers: '',
    },
    {
      slug: 'spaces',
      title: 'Where numbers start',
      summary:
        'Glyph positions start at the paragraph origin. Use `anchorOffset` to place them relative to the text object.',
      use: 'Marks that sit in the wrong place as soon as you set an anchor.',
      note: 'caret() and hitTest() include the anchor already. All count down; Three.js counts up.',
      params: [pick('x', 'center', 'left', 'center', 'right'), pick('y', 'middle', 'top', 'middle', 'bottom')],
      show: /(?:left|top) = |anchorOffset \}/gu,
      code: `<Text
  ref={word}
  font={serif}
  position={[7, -4, 0]}
  constraints={{ anchor: { x: '$x', y: '$y' } }}
  style={{ fontSize: 2.4 }}
>
  Offset
</Text>
const { anchorOffset } = word.measure();
const g = word.glyphs();
const left = 7 + anchorOffset.x;
const top = -4 - anchorOffset.y;
{Array.from(g.glyphIds).map((id, i) => (
  <Shape
    key={i}
    path={path((pen) =>
      pen.rect(0, 0, g.glyphInkWidths[i], g.glyphInkHeights[i]))}
    position={[left + g.glyphInkX[i], top - g.glyphInkY[i], 0]}
    fill={null}
    stroke={silver}
    strokeWidth={0.03}
  />
))}
<Shape
  path={path((pen) =>
    pen.moveTo(0, 0).lineTo(anchorOffset.x, anchorOffset.y))}
  position={[7, -4, 0]}
  fill={null}
  stroke={gold}
  strokeWidth={0.06}
/>
<Shape path={dot} position={[7, -4, 0]} fill={pink} />
<Shape path={dot} position={[left, top, 0]} fill={gold} />`,
      covers: '',
    },
  ],
};
