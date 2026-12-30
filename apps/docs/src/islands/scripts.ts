import { n, pick, type IslandData } from './kinds.js';

export const scripts: IslandData = {
  slug: 'scripts',
  title: 'Scripts',
  about: 'Shape mixed scripts with ordered font fallback, language settings, and bidirectional layout.',
  drawing: 'pointed',
  exhibits: [
    {
      slug: 'arabic',
      title: 'Arabic',
      summary:
        'Pass Arabic in source order. Glyph joins letters, positions marks, and lays out the right-to-left runs.',
      use: 'Any joined or stacked script, with no settings.',
      note: 'Write it in reading order. The shaper joins and orders the letters.',
      params: [n('size', 3, 1.5, 3.6, 0.1)],
      code: `<Text
  font={arabic}
  style={{ fontSize: $size, color: gold }}
>
  مدينة الحروف
</Text>`,
      covers: '',
    },
    {
      slug: 'direction',
      title: 'Direction',
      summary: 'Set `direction` to `auto`, `ltr`, or `rtl` to control the base reading `direction`.',
      use: 'Fixing a line that opens with a number or a brand name.',
      note: 'auto is right for nearly everything. Set it when the opening misleads.',
      params: [pick('direction', 'auto', 'auto', 'ltr', 'rtl')],
      code: `<Text
  font={createFontStack(arabic, inter)}
  constraints={{
    width: { mode: 'exact', size: 14 },
  }}
  style={{ fontSize: 1.7, direction: '$direction' }}
>
  Glyph 3 مدينة الحروف
</Text>`,
      covers: '',
    },
    {
      slug: 'language',
      title: 'Language',
      summary: 'Set `language` to a tag such as `tr` to request localized glyph forms when the font provides them.',
      use: 'Letters whose shape depends on the language, as in Serbian or Turkish.',
      note: 'It changes a line only where the font holds forms for that language.',
      params: [pick('language', 'en', 'en', 'tr', 'nl', 'ar')],
      code: `<Text
  font={serif}
  style={{ fontSize: 2.6, language: '$language' }}
>
  {'office\\nfinish'}
</Text>`,
      covers: '',
    },
    {
      slug: 'fallback',
      title: 'Fallback',
      summary: 'Use `createFontStack()` to try fonts in order and keep a grapheme cluster together.',
      use: 'Icons in a sentence, or one string in several scripts.',
      note: 'A font may appear once. Naming it twice throws a TypeError.',
      params: [n('size', 1.8, 1, 2.4)],
      show: /= createFontStack/gu,
      code: `const everything = createFontStack(serif, arabic);

<Text
  font={everything}
  style={{ fontSize: $size, lineHeight: 1.6 }}
>
  {'City of letters\\nمدينة الحروف'}
</Text>`,
      covers: '#createFontStack',
    },
    {
      slug: 'missing',
      title: 'Missing letters',
      summary: 'Check `measure().missingGlyphCount` for glyphs the configured fonts could not draw.',
      use: 'Checking names people typed against the fonts you ship.',
      note: 'A missing letter draws the font’s own blank box.',
      params: [],
      show: /missingGlyphCount/gu,
      code: `<Text
  ref={line}
  font={serif}
  style={{ fontSize: 1.8 }}
>
  Glyph مدينة
</Text>
<Text
  position={[0, -4, 0]}
  style={{ fontSize: 1.1, color: gold }}
>
  {line.measure().missingGlyphCount + ' letters missing'}
</Text>`,
      covers: '',
    },
    {
      slug: 'line-breaks',
      title: 'Lines without spaces',
      summary: 'Glyph uses Unicode line break rules to wrap Japanese text without spaces between words.',
      use: 'Chinese, Japanese and Korean text at any width.',
      note: 'A line never starts with a full stop or a comma. The rules are Unicode’s, so there is nothing to turn on.',
      params: [n('width', 11.2, 3, 14, 0.1), n('size', 1.5, 0.8, 2.4)],
      show: /constraints/gu,
      code: `const story =
  '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。';

<Text
  font={japanese}
  constraints={{ width: { mode: 'exact', size: $width } }}
  style={{ fontSize: $size, lineHeight: 1.3, language: 'ja' }}
>
  {story}
</Text>
<Shape
  path={path('M0 0V8.6')}
  position={[$width, 0, 0]}
  fill={null}
  stroke={gold}
  strokeWidth={0.05}
/>`,
      covers: '',
    },
    {
      slug: 'devanagari',
      title: 'Devanagari',
      summary: 'Glyph shapes Devanagari conjuncts and positions vowel marks from text in its original order.',
      use: 'Hindi, Marathi and Nepali, typed as they are spoken.',
      note: 'Draw a word as one text. Letters drawn apart, as in the first line, cannot join.',
      params: [n('typed', 6, 1, 6, 1)],
      show: /const word|\.slice/gu,
      code: `const word = 'हिन्दी';

{word.split('').map((letter, i) => (
  <Text
    font={devanagari}
    position={[0.6 + i * 2.2, 0, 0]}
    style={{ fontSize: 1.5, color: i < $typed ? gold : '#77736c' }}
  >
    {letter}
  </Text>
))}
<Text
  font={devanagari}
  position={[0, -2.2, 0]}
  style={{ fontSize: 5.6 }}
>
  {word.slice(0, $typed)}
</Text>`,
      covers: '',
    },
    {
      slug: 'mixed',
      title: 'Both ways',
      summary:
        'Glyph reorders left-to-right and right-to-left runs for display while keeping source offsets in input order.',
      use: 'Addresses, prices and product names inside Hebrew or Arabic.',
      note: 'The numbers are the typed order. Store text that way and never turn it round.',
      params: [pick('direction', 'auto', 'auto', 'ltr', 'rtl')],
      show: /direction:|= line\.glyphs/gu,
      code: `<Text
  ref={line}
  font={createFontStack(hebrew, serif)}
  style={{ fontSize: 1.9, direction: '$direction' }}
>
  רחוב Allenby 40
</Text>
const g = line.glyphs();
{Array.from(g.clusters).map((typed, i) => (
  <Text
    position={[g.x[i] + g.glyphAdvances[i] / 2, -3.1 - (typed % 3) * 0.9, 0]}
    constraints={{ anchor: { x: 'center' } }}
    style={{ fontSize: 0.75, color: g.glyphBidiLevels[i] % 2 ? gold : silver }}
  >
    {typed + 1 + ''}
  </Text>
))}`,
      covers: '',
    },
    {
      slug: 'thai',
      title: 'Thai',
      summary:
        'Glyph positions Thai vowel and tone marks together. Add a zero-width space to mark a possible line break.',
      use: 'Thai, and any script that stacks its marks.',
      note: 'Thai has no spaces and Glyph has no Thai word list. Put U+200B where a line may break.',
      params: [n('marks', 2, 0, 2, 1)],
      show: /'ที่'/gu,
      code: `{['ที่', 'ผู้', 'นี้', 'คู่'].map((word, i) => (
  <Text
    font={thai}
    position={[i * 3.6, -1, 0]}
    style={{ fontSize: 4.6 }}
  >
    {word.slice(0, 1 + $marks)}
  </Text>
))}`,
      covers: '',
    },
    {
      slug: 'korean',
      title: 'Korean',
      summary: 'A Korean font can shape a sequence of Hangul jamo into syllable blocks.',
      use: 'Names and text that reach you as single letters.',
      note: 'A line may break between any two blocks, inside a word too. Spaces are not needed.',
      params: [n('typed', 6, 1, 6, 1)],
      show: /const raw|\.slice/gu,
      code: `const raw = '\\u1112\\u1161\\u11ab\\u1100\\u1173\\u11af';

{'ㅎㅏㄴㄱㅡㄹ'.split('').map((letter, i) => (
  <Text
    font={korean}
    position={[i * 2.2, 0, 0]}
    style={{ fontSize: 1.5, color: i < $typed ? gold : '#77736c' }}
  >
    {letter}
  </Text>
))}
<Text
  font={korean}
  position={[0, -2.2, 0]}
  style={{ fontSize: 5.4 }}
>
  {raw.slice(0, $typed)}
</Text>`,
      covers: '',
    },
    {
      slug: 'chinese',
      title: 'Chinese',
      summary:
        'Unicode line breaking normally keeps closing punctuation, such as a full-width comma, with preceding text.',
      use: 'Columns of Chinese with both edges straight.',
      note: 'justify stretches word spaces, and there are none here. Make the width a whole number of letters.',
      params: [n('across', 7, 5, 8, 1)],
      show: /constraints/gu,
      code: `<Text
  font={chinese}
  constraints={{
    width: { mode: 'exact', size: $across * 1.7 },
  }}
  style={{
    fontSize: 1.7,
    lineHeight: 1.2,
    language: 'zh-Hans',
  }}
>
  天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。
</Text>
{Array.from({ length: $across * 4 }, (_, i) => (
  <Shape
    path={path('M0 0H1.7V2.04H0Z')}
    position={[(i % $across) * 1.7, Math.floor(i / $across) * -2.04, 0]}
    fill={null}
    stroke={gold}
    strokeWidth={0.03}
    strokeOpacity={0.4}
  />
))}`,
      covers: '',
    },
    {
      slug: 'every-script',
      title: 'All at once',
      summary: 'Supply fonts for each writing system in one stack to set multilingual text in a single paragraph.',
      use: 'Names, chat and place names from anywhere.',
      note: 'Fonts are asked in order, so put the look you want first and the large ones last.',
      params: [n('size', 1.65, 0.8, 1.8)],
      show: /createFontStack|const hello/gu,
      code: `const size = $size;
const hello =
  'Hello مرحبا\\nनमस्ते שלום\\n你好 สวัสดี\\nこんにちは\\n안녕하세요';
const world = createFontStack(
  serif,
  arabic,
  hebrew,
  devanagari,
  thai,
  korean,
  chinese,
  japanese,
);

<Text
  font={world}
  style={{ fontSize: size, lineHeight: 1.1 }}
>
  {hello}
</Text>`,
      covers: '',
    },
  ],
};
