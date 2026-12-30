import { n, pick, type IslandData } from './kinds.js';

export const type: IslandData = {
  slug: 'type',
  title: 'Type',
  about: 'How letters look: size, leading, space, features, colour and rules. Everything here is a field of `style`.',
  drawing: 'arcade',
  exhibits: [
    {
      slug: 'text',
      title: 'Text',
      summary: 'One element, one font, one string. It is shaped, laid out and drawn.',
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
      summary: 'Size and leading are in the units of your scene.',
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
      summary: 'Letter spacing adjusts the space between letters across a text run.',
      presentation: 'specimen',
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
      summary: 'Adds to the gap between words and leaves the letters alone.',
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
      summary: 'Switch on what the type designer drew: ligatures, figures, alternates.',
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
      summary: 'Some letters are drawn as one, so their dots and hooks do not collide.',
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
      summary: 'A coding font redraws an arrow or a comparison as one sign.',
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
      summary: 'Colour and opacity are separate, and both pass down to spans.',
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
      summary: 'Style part of a line where you write it. No offsets to count.',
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
      summary: 'Underline, overline and strike through, placed by the font.',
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
      summary: 'Name your styles once, then stack them. Later ones win.',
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
