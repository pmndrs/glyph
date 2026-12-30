import { n, pick, type IslandData } from './kinds.js';

export const type: IslandData = {
  slug: 'type',
  title: 'Type',
  about:
    'Set type size, spacing, OpenType features, and colour. Apply styles to a whole text object or to individual spans.',
  drawing: 'arcade',
  exhibits: [
    {
      slug: 'text',
      title: 'Text',
      summary:
        'Create a text object with a loaded font. Glyph shapes the characters, breaks lines, and renders the result.',
      use: 'Any text in a 3D scene: labels, headings, whole pages.',
      note: 'Load the font first. A text whose font has not loaded has nothing to draw.',
      params: [n('size', 2.3, 0.6, 3.2)],
      code: `<Text font={serif} style={{ fontSize: $size }}>
  Every letter
  is a drawing
</Text>`,
      demo: `<Text font={serif} style={{ fontSize: $size, lineHeight: 1.05 }}>
  {'Every letter\\nis a drawing'}
</Text>`,
      covers: 'three#Text react#Text vue#Text three/typegpu#Text',
    },
    {
      slug: 'size',
      title: 'Size',
      summary: 'Set `fontSize` in scene units and `lineHeight` as a multiple of that size.',
      use: 'Setting a scale of headings and body copy.',
      note: 'lineHeight multiplies fontSize. 1.2 to 1.5 suits running text.',
      params: [n('size', 1.5, 0.5, 2.4), n('leading', 1.15, 0.8, 2)],
      code: `<Text
  font={inter}
  style={{
    fontSize: $size,
    lineHeight: $leading,
  }}
>
  {'Aa Bb Cc\\nDd Ee Ff\\nGg Hh Ii'}
</Text>`,
      covers: '',
    },
    {
      slug: 'tracking',
      title: 'Tracking',
      summary: 'Use `letterSpacing` to tighten or loosen a text run. Negative values bring letters closer.',
      use: 'Opening up capitals, tightening display type.',
      note: 'Tracking pulls joined scripts apart. Leave it at zero for Arabic.',
      params: [n('tracking', 0, -0.4, 1.2, 0.01)],
      code: `<Text
  ref={word}
  font={serif}
  style={{
    fontSize: 3.6,
    letterSpacing: $tracking,
  }}
>
  AVATAR
</Text>
{Array.from(word.glyphs().x).map((x) => (
  <Shape
    path={path('M0 0V5')}
    position={[x, 0, 0]}
    fill={null}
    stroke={gold}
    strokeWidth={0.03}
  />
))}`,
      covers: '',
    },
    {
      slug: 'word-space',
      title: 'Word space',
      summary: 'Set `wordSpacing` in scene units to widen or narrow the gaps between words.',
      use: 'Loosening tightly set capitals or a tracked-out line.',
      note: 'It is an amount in scene units, on top of the font’s own space.',
      params: [n('space', 0.5, -0.3, 2.5)],
      code: `<Text
  font={inter}
  style={{
    fontSize: 1.5,
    wordSpacing: $space,
  }}
>
  {'one two three\\nfour five six'}
</Text>`,
      covers: '',
    },
    {
      slug: 'features',
      title: 'Features',
      summary: 'Set OpenType tags in `features` to control substitutions and spacing such as ligatures and kerning.',
      use: 'Joining or splitting ligatures, fractions, small caps.',
      note: 'A bake keeps the common features only. Keep others with --layout-features.',
      params: [n('liga', 1, 0, 1, 1), n('kern', 1, 0, 1, 1)],
      code: `<Text
  font={serif}
  style={{
    fontSize: 2.6,
    features: [
      { tag: 'liga', value: $liga },
      { tag: 'kern', value: $kern },
    ],
  }}
>
  {'office\\nAVATAR'}
</Text>`,
      covers: '',
    },
    {
      slug: 'ligatures',
      title: 'Ligatures',
      summary:
        'Set `ligatures` to `normal` to enable optional font `ligatures`. Leave them off to keep those glyphs separate.',
      use: 'Book faces, headings, anything with an f in it.',
      note: 'They are off until a style asks for them. Tracking does not part them: turn them off when you space letters out.',
      params: [pick('ligatures', 'normal', 'normal', 'none'), n('tracking', 0, 0, 0.6, 0.01)],
      code: `<Text
  ref={word}
  font={serif}
  style={{
    fontSize: 3.6,
    lineHeight: 1.25,
    letterSpacing: $tracking,
    ligatures: '$ligatures',
  }}
>
  {'waffle\\nfinish'}
</Text>
const g = word.glyphs();
{Array.from(g.glyphAdvances).map((wide, i) => (
  <Shape
    path={path((pen) => pen.rect(0.08, 0, wide - 0.16, 0.12))}
    position={[g.x[i], -g.y[i] - 0.35, 0]}
    fill={gold}
  />
))}`,
      show: /ref=|ligatures/gu,
      covers: '',
    },
    {
      slug: 'code-ligatures',
      title: 'Code ligatures',
      summary: 'Enable ligatures in a programming font to combine operators such as `=>` into a single form.',
      use: 'Editors, terminals and code on a page, as beside this one.',
      note: 'Each sign keeps its own cell, so columns and carets stay where they were.',
      params: [pick('ligatures', 'normal', 'normal', 'none')],
      code: `const signs = '=> !==\\n</ >=';

<Text
  font={mono}
  style={{
    fontSize: 3.6,
    lineHeight: 1.25,
    ligatures: '$ligatures',
  }}
>
  {signs}
</Text>`,
      covers: '',
    },
    {
      slug: 'color',
      title: 'Colour',
      summary: 'Set `color` for the ink and `opacity` to fade it. Inline spans inherit these values independently.',
      use: 'Fading a label without knowing its colour.',
      note: 'Write six or eight hex digits. Three-digit colours are refused.',
      params: [pick('color', '#e8b64c', '#e8b64c', '#2bdcf6', '#caf543', '#ff4d82', '#00f7a3'), n('opacity', 1, 0, 1)],
      code: `<Text
  font={black}
  style={{
    fontSize: 3,
    color: '$color',
    opacity: $opacity,
  }}
>
  Colour
</Text>`,
      covers: '',
    },
    {
      slug: 'spans',
      title: 'Spans',
      summary: 'Use `span()` to change the font or style of part of a paragraph.',
      use: 'Emphasis, inline code, a second typeface in a sentence.',
      note: 'A span takes a font, a style, or both. It is still one paragraph.',
      params: [n('size', 1.9, 0.8, 2.6)],
      code: `<Text style={{ fontSize: 1.5, lineHeight: 1.4 }}>
  {txt\`Set \${span(serif, { fontSize: $size })\`serif\`} and
\${span(black, { color: gold })\`black\`} in one
\${span({ decoration: { underline: true } })\`paragraph\`}\`}
</Text>`,
      covers: '#txt #span three#span three/typegpu#span',
    },
    {
      slug: 'rules',
      title: 'Rules',
      summary:
        'Use `decoration` to add an underline, an overline, or a strikethrough. Adjust `thickness` and `offset` as needed.',
      use: 'Links, prices, headings with a rule.',
      note: 'Only the solid style is drawn. The others are refused, not faked.',
      params: [n('thickness', 0.12, 0.02, 0.5, 0.01), n('offset', 0.25, -0.5, 0.8, 0.01)],
      code: `<Text
  font={serif}
  style={{
    fontSize: 2.6,
    decoration: {
      underline: true,
      color: gold,
      thickness: $thickness,
      offset: $offset,
    },
  }}
>
  Underline
</Text>`,
      covers: 'three#Decorations three/typegpu#Decorations',
    },
    {
      slug: 'styles',
      title: 'Styles',
      summary: 'Create named presets with `TextStyle.create()`. When you combine them, later values take precedence.',
      use: 'A type system shared by a whole application.',
      note: 'The rules are checked when you create them, not when they are used.',
      params: [n('size', 1.6, 0.8, 2.4)],
      show: /TextStyle\.create|\[type\.body/gu,
      code: `const type = TextStyle.create({
  body: { fontSize: $size, color: silver },
  loud: { color: gold, letterSpacing: 0.12 },
});

<Text font={inter} style={type.body}>
  Body
</Text>
<Text
  font={inter}
  style={[type.body, type.loud]}
  position={[0, -3, 0]}
>
  Body, loud
</Text>`,
      covers: '#TextStyle three#TextStyle three/typegpu#TextStyle',
    },
  ],
};
