import { n, pick, type IslandData } from './kinds.js';

export const paragraph: IslandData = {
  slug: 'paragraph',
  title: 'Paragraph',
  about: 'Set the space available to a paragraph and control wrapping, alignment, columns, and overflow.',
  drawing: 'tower',
  exhibits: [
    {
      slug: 'measure',
      title: 'Measure',
      summary: 'Set `constraints.width` to an exact width or a maximum. Glyph wraps lines to fit the available space.',
      use: 'Any text longer than a label.',
      note: 'exact always takes the width. at-most shrinks to the widest line.',
      params: [n('width', 11, 4, 14, 0.1), pick('mode', 'exact', 'exact', 'at-most')],
      code: `<Text
  font={serif}
  constraints={{
    width: { mode: '$mode', size: $width },
  }}
  style={{ fontSize: 1.1, lineHeight: 1.3 }}
>
  {story}
</Text>
<Shape
  path={path('M0 0V9')}
  position={[$width, 0, 0]}
  fill={null}
  stroke={gold}
  strokeWidth={0.05}
/>`,
      covers: '#Constraints',
    },
    {
      slug: 'wrap',
      title: 'Wrap',
      summary: 'Choose word or grapheme wrapping. Set `wrap` to `none` to keep only explicit line breaks.',
      use: 'character for code and addresses, none for single-line labels.',
      note: 'none still honours the line breaks you wrote yourself.',
      params: [pick('wrap', 'word', 'word', 'character', 'none'), n('width', 9, 3, 14, 0.1)],
      code: `<Text
  font={inter}
  layout={{ wrap: '$wrap' }}
  constraints={{
    width: { mode: 'exact', size: $width },
  }}
  style={{ fontSize: 1.3 }}
>
  Extraordinarily long words behave
</Text>`,
      covers: '',
    },
    {
      slug: 'align',
      title: 'Align',
      summary: 'Set `align` to `start`, `center`, `end`, or `justify`. Start and `end` follow the reading direction.',
      use: 'start suits every script. It is left in English and right in Arabic.',
      note: 'Alignment needs a width to align within.',
      params: [pick('align', 'center', 'start', 'center', 'end', 'justify')],
      code: `<Text
  font={serif}
  layout={{ align: '$align' }}
  constraints={{
    width: { mode: 'exact', size: 13 },
  }}
  style={{ fontSize: 1.15, lineHeight: 1.3 }}
>
  {story}
</Text>`,
      covers: '',
    },
    {
      slug: 'justify',
      title: 'Justify',
      summary:
        'Use `maxWordSpaceRatio` to limit how far word spaces stretch. Enable `letterSpaceExpansion` to spread the rest.',
      use: 'Even columns without rivers of white.',
      note: 'The last line stays ragged unless lastLine is justify.',
      params: [n('stretch', 1.6, 1, 4, 0.1), n('letters', 0.05, 0, 0.3, 0.01), pick('last', 'auto', 'auto', 'justify')],
      code: `<Text
  font={serif}
  layout={{
    align: 'justify',
    lastLine: '$last',
    justify: {
      maxWordSpaceRatio: $stretch,
      letterSpaceExpansion: $letters,
    },
  }}
  constraints={{
    width: { mode: 'exact', size: 13 },
  }}
  style={{ fontSize: 1.15, lineHeight: 1.3 }}
>
  {story}
</Text>`,
      covers: '',
    },
    {
      slug: 'indent',
      title: 'Indent',
      summary:
        'Set `firstLineIndent` to inset the opening line and `spaceBefore` or `spaceAfter` to separate paragraphs.',
      use: 'Setting a run of paragraphs like a book.',
      note: 'spaceAfter is counted by measure(), so the next paragraph can sit under it.',
      params: [n('indent', 1.6, 0, 5, 0.1), n('before', 0.5, 0, 3, 0.1)],
      code: `<Text
  font={serif}
  layout={{
    firstLineIndent: $indent,
    spaceBefore: $before,
    spaceAfter: 0.5,
  }}
  constraints={{
    width: { mode: 'exact', size: 13 },
  }}
  style={{ fontSize: 1.15, lineHeight: 1.3 }}
>
  {story}
</Text>`,
      covers: '',
    },
    {
      slug: 'columns',
      title: 'Columns',
      summary: 'Set `columns.count` and `columns.gap` to fill columns in order inside an exact width.',
      use: 'Long copy on a wide surface.',
      note: 'Columns fill one after another. They are not evened out at the end.',
      params: [n('count', 2, 1, 3, 1), n('gap', 1, 0.2, 3, 0.1)],
      code: `<Text
  font={serif}
  layout={{ columns: { count: $count, gap: $gap } }}
  constraints={{
    width: { mode: 'exact', size: 14 },
    height: { mode: 'exact', size: 6.5 },
  }}
  style={{ fontSize: 0.86, lineHeight: 1.3 }}
>
  {story + ' ' + story}
</Text>`,
      covers: '',
    },
    {
      slug: 'overflow',
      title: 'Overflow',
      summary:
        'Choose whether a line crossing the height limit stays visible, is clipped, or gives way to an ellipsis.',
      use: 'Cards and lists where the box is fixed and the copy is not.',
      note: 'measure().overflowed says whether anything was left out.',
      params: [pick('overflow', 'ellipsis', 'visible', 'clip', 'ellipsis'), n('height', 4.6, 1.5, 9, 0.1)],
      code: `<Text
  font={serif}
  layout={{ overflow: '$overflow' }}
  constraints={{
    width: { mode: 'exact', size: 11 },
    height: { mode: 'exact', size: $height },
  }}
  style={{ fontSize: 1.15, lineHeight: 1.3 }}
>
  {story}
</Text>
<Shape
  path={path((pen) => pen.rect(0, 0, 11, $height))}
  fill={null}
  stroke={gold}
  strokeWidth={0.05}
/>`,
      covers: '',
    },
    {
      slug: 'max-lines',
      title: 'Max lines',
      summary: 'Set `maxLines` to cap a paragraph. Use `ellipsis` overflow to mark omitted text.',
      use: 'Two-line titles in a grid.',
      note: 'Pair it with overflow: ellipsis to show that there is more.',
      params: [n('lines', 2, 1, 6, 1)],
      code: `<Text
  font={serif}
  layout={{ maxLines: $lines, overflow: 'ellipsis' }}
  constraints={{
    width: { mode: 'exact', size: 11 },
  }}
  style={{ fontSize: 1.3, lineHeight: 1.3 }}
>
  {story}
</Text>`,
      covers: '',
    },
    {
      slug: 'drop-cap',
      title: 'Drop cap',
      summary: 'Style the opening span at a larger size. Set `dropCap` to reserve room for it across several lines.',
      use: 'The opening of a story.',
      note: 'It is still the same text, so selection and copying keep working.',
      params: [n('lines', 3, 2, 5, 1), n('gap', 0.3, 0, 1.5)],
      code: `<Text
  font={serif}
  layout={{
    dropCap: { lines: $lines, marginInline: $gap },
  }}
  constraints={{
    width: { mode: 'exact', size: 13 },
  }}
  style={{ fontSize: 1.05, lineHeight: 1.3 }}
>
  {txt\`\${span({ fontSize: $lines * 1.6, color: gold })\`A\`}\${story.slice(1)}\`}
</Text>`,
      covers: '',
    },
    {
      slug: 'anchor',
      title: 'Anchor',
      summary: 'Set `constraints.anchor` to align an edge, the center, or a baseline with the text object’s position.',
      use: 'Centring a label on a point, or sitting type on a baseline.',
      note: 'The vertical names match the numbers measure() returns.',
      params: [
        pick('x', 'center', 'left', 'center', 'right'),
        pick('y', 'middle', 'top', 'middle', 'bottom', 'first-baseline', 'cap-height-top', 'x-height-top'),
      ],
      code: `<Text
  font={serif}
  position={[7, -4, 0]}
  constraints={{ anchor: { x: '$x', y: '$y' } }}
  style={{ fontSize: 2.6 }}
>
  Glyph
</Text>
<Shape
  path={path('M-7 0H7M0 -4V4')}
  position={[7, -4, 0]}
  fill={null}
  stroke={gold}
  strokeWidth={0.04}
/>`,
      covers: 'three#Constraints three/typegpu#Constraints',
    },
    {
      slug: 'layouts',
      title: 'Layouts',
      summary:
        'Use `ParagraphLayout.create()` for named presets. Apply them in order to override individual layout fields.',
      use: 'House rules for body copy, captions and quotes.',
      note: 'A later entry replaces a whole field, such as all of justify.',
      params: [n('width', 13, 6, 14, 0.1)],
      show: /ParagraphLayout\.create|\[set\.book/gu,
      code: `const set = ParagraphLayout.create({
  book: { align: 'justify', firstLineIndent: 1.4 },
  short: { maxLines: 3, overflow: 'ellipsis' },
});

<Text
  font={serif}
  layout={[set.book, set.short]}
  constraints={{
    width: { mode: 'exact', size: $width },
  }}
  style={{ fontSize: 1.2, lineHeight: 1.3 }}
>
  {story}
</Text>`,
      covers: '#ParagraphLayout three#ParagraphLayout three/typegpu#ParagraphLayout',
    },
  ],
};
