import { n, pick, type IslandData } from './kinds.js';

export const fonts: IslandData = {
  slug: 'fonts',
  title: 'Fonts',
  about: 'Bake font assets, load them for rendering, or subset them to the characters and features you need.',
  drawing: 'factory',
  exhibits: [
    {
      slug: 'load',
      title: 'Load',
      summary:
        'Use `glyph.fontFace()` to load a baked asset with its raster format, then reuse the loaded font for text.',
      use: 'The start of every project.',
      note: 'Texts hold the font for you. It is freed when the last one lets go.',
      params: [],
      code: `import { glyph, slug } from '@pmndrs/glyph';

await glyph.init();

const Inter = glyph.fontFace('/fonts/Inter.font.glb', {
  format: slug,
  family: 'Inter',
});
await Inter.load();`,
      demo: `<Text font={inter} style={{ fontSize: 3.2 }}>Inter</Text>
<Text font={inter} position={[0, -4.6, 0]} style={{ fontSize: 1, color: gold }}>ABCDEFGHIJKLM 0123456789</Text>`,
      covers: '#GlyphFontError',
    },
    {
      slug: 'command',
      title: 'Command line',
      summary: 'Run `glyph bake` to turn a source font into a Glyph asset in the raster format you select.',
      use: 'A build step, or once by hand for each typeface.',
      note: '--unicodes and --layout-features decide the size. Bake what you show.',
      params: [],
      code: `// npx glyph bake
//   --input  Inter-Regular.ttf
//   --output Inter.font.glb
//   --slug
//   --msdf
//   --unicodes U+0020-007E
//   --layout-features tnum
//   --outlines`,
      demo: `<Text font={serif} style={{ fontSize: 2.2 }}>Inter-Regular.ttf</Text>
<Shape path={path('M1 0V3M0.3 2.2L1 3L1.7 2.2')} position={[0, -3.2, 0]} fill={null} stroke={gold} strokeWidth={0.14} strokeEnd={Math.min(1, (time * 0.6) % 1.6)} />
<Text font={serif} position={[0, -6.6, 0]} style={{ fontSize: 2.2, color: gold }}>Inter.font.glb</Text>`,
      covers: '',
    },
    {
      slug: 'bake',
      title: 'Bake in code',
      summary: 'Use `bakeFont()` in a Node build script to generate Glyph assets from source fonts.',
      use: 'Bundler plugins, or a server that prepares uploads.',
      note: 'This one runs in Node. In a page, use the worker.',
      params: [],
      code: `import { bakeFont } from '@pmndrs/glyph/bake';
import { rasterBake } from '@pmndrs/glyph/baker';
import { slugBaker } from '@pmndrs/glyph/bakers/slug';

const report = await bakeFont({
  input: 'Inter-Regular.ttf',
  output: 'public/Inter.font.glb',
  font: { fontFaceIndex: 0 },
  rasters: [
    rasterBake(slugBaker, {
      packaging: 'embedded',
      options: {},
    }),
  ],
});`,
      demo: `{['shape', 'curves', 'bands', 'pack'].map((step, i) => <Text key={i} font={black} position={[i * 0.9, -i * 2.1, 0]} style={{ fontSize: 1.7, color: Math.floor(time * 1.2) % 4 === i ? gold : silver }}>{step}</Text>)}`,
      covers:
        'bake#bakeFont bake#bakeProject bake#createFontBaker bake#createFontBakerFromInstance bake#fontBakerWasmUrl baker#rasterBake bake#NodeBakeError bake#FontBakeError',
    },
    {
      slug: 'worker',
      title: 'Bake in the page',
      summary: 'Use `bakeFontInWorker()` to bake font bytes in the browser without running the bake on the UI thread.',
      use: 'Fonts people upload, or a prototype with no build step.',
      note: 'Baking before you ship is best. Load only font files you baked yourself.',
      params: [],
      code: `import { bakeFontInWorker } from
  '@pmndrs/glyph/runtime-bake';

const baked = await bakeFontInWorker({
  source: bytes,
  sourceUrl: '/fonts/Upload.ttf',
  onProgress: ({ stage, completed, total }) =>
    show(stage, completed / total),
});`,
      demo: `const count = baked.fonts.length;
const room = 9.6 / Math.max(1, count);
{count > 0 ? null : <Shape path={path((pen) => pen.rect(0, 0, 13, 1, 0.5))} position={[0, -3, 0]} fill={null} stroke={silver} strokeWidth={0.08} />}
{baked.part > 0 && count === 0 ? <Shape path={path('M0.5 0.5H12.5')} position={[0, -3, 0]} fill={null} stroke={gold} strokeWidth={0.6} strokeCap="round" strokeEnd={baked.part} /> : null}
{count > 0 ? null : <Text font={inter} position={[0, -5, 0]} style={{ fontSize: 1.1 }}>{baked.said}</Text>}
{baked.fonts.map((font, i) => (
  <Text key={'name' + i} font={mono} position={[0, 0.4 - i * room, 0]} style={{ fontSize: 0.5, color: gold }}>{baked.names[i]}</Text>
))}
{baked.fonts.map((font, i) => (
  <Text
    key={baked.names[i]}
    font={font}
    position={[0, -0.3 - i * room, 0]}
    constraints={{ width: { mode: 'exact', size: 14 } }}
    layout={{ maxLines: count === 1 ? 3 : 2, overflow: 'clip' }}
    style={{ fontSize: count === 1 ? 2.2 : 3.4 / count, lineHeight: 1.25 }}
  >
    {baked.text}
  </Text>
))}`,
      covers: 'runtime-bake#bakeFontInWorker',
    },
    {
      slug: 'bakers',
      title: 'Bakers',
      summary: 'Import a format-specific baker when your build only needs Bitmap, MSDF, or Slug.',
      use: 'Choosing formats, or running the Wasm in a place of your own.',
      note: 'The create functions take the Wasm yourself, for hosts without fetch.',
      params: [],
      code: `import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { msdfBaker } from '@pmndrs/glyph/bakers/msdf';
import { slugBaker } from '@pmndrs/glyph/bakers/slug';

const rasters = [
  rasterBake(bitmapBaker, {
    packaging: 'embedded',
    options: { strikes: [16, 32] },
  }),
  rasterBake(slugBaker, {
    packaging: 'embedded',
    options: {},
  }),
];`,
      demo: `{Array.from({ length: 48 }, (_, i) => <Shape key={i} path={path((pen) => pen.rect(0, 0, 0.5, 0.5))} position={[(i % 8) * 0.56, -Math.floor(i / 8) * 0.56, 0]} fill={silver} fillOpacity={(i * 7) % 11 / 10} />)}
<Text font={code} position={[5, 0, 0]} style={{ fontSize: 4, color: white }}>a</Text>
<Text font={serif} position={[9.6, 0, 0]} style={{ fontSize: 4, color: gold }}>a</Text>`,
      covers:
        'bakers/bitmap#bitmapBaker bakers/bitmap#bitmapBakerFromCore bakers/bitmap#createBitmapBaker bakers/bitmap#createBitmapBakerFromInstance bakers/bitmap#BitmapBakeError bakers/msdf#msdfBaker bakers/msdf#msdfBakerFromCore bakers/msdf#createMsdfBaker bakers/msdf#createMsdfBakerFromInstance bakers/msdf#MsdfBakeError bakers/slug#slugBaker bakers/slug#slugBakerFromCore bakers/slug#createSlugBaker bakers/slug#createSlugBakerFromInstance bakers/slug#SlugBakeError',
    },
    {
      slug: 'inspect',
      title: 'Inspect',
      summary: 'Use `inspectFont()` to read source font metadata and `validateFontArtifact()` to check a baked asset.',
      use: 'Checks in a build, or a look before you subset.',
      note: 'validateFontArtifact reads the whole file and throws on the first fault.',
      params: [],
      code: `import {
  inspectFont,
  validateFontArtifact,
} from '@pmndrs/glyph/bake';

const about = await inspectFont({
  input: 'Inter-Regular.ttf',
});

const { glyphCount } = await validateFontArtifact(
  await readFile('Inter.font.glb'),
);`,
      demo: `<Text ref={sample} font={serif} style={{ fontSize: 7 }}>Ag</Text>
{sample.measure().lines.map((line, i) => <Shape key={i} path={path('M-1 0H12')} position={[0, -line.baseline, 0]} fill={null} stroke={gold} strokeWidth={0.05} />)}`,
      covers: 'bake#inspectFont bake#validateFontArtifact bake#FontArtifactValidationError',
    },
    {
      slug: 'fresh',
      title: 'Up to date',
      summary: 'Use `fontIsUpToDate()` to skip rebaking when the source and bake options still match.',
      use: 'Keeping rebuilds quick.',
      note: 'It compares fingerprints, not dates, so a fresh checkout is not a rebuild.',
      params: [],
      code: `import { fingerprint } from '@pmndrs/glyph';

const before = fingerprint.source(sourceBytes);
const baked = fingerprint.artifact(bakedBytes);`,
      demo: `<Text font={mono} constraints={{ width: { mode: 'exact', size: 14 } }} layout={{ wrap: 'character' }} style={{ fontSize: 1.2, color: gold }}>{fingerprint.source(bytes('Inter'))}</Text>`,
      covers: '#fingerprint #compatibilityFingerprint bake#fontIsUpToDate',
    },
    {
      slug: 'icons',
      title: 'Icons',
      summary: 'Put an icon font in a font stack and insert its code points inline with text.',
      use: 'Buttons, menus, status lines.',
      note: 'Stack the icons behind your text font, and one string can hold both.',
      params: [pick('icon', 'rocket', 'rocket', 'heart', 'bolt', 'bell', 'leaf', 'music', 'moon'), n('size', 5, 2, 7)],
      show: /createFontStack|fromCodePoint/gu,
      code: `const map = {
  rocket: 0xf135, heart: 0xf004, bolt: 0xf0e7, bell: 0xf0f3,
  leaf: 0xf06c, music: 0xf001, moon: 0xf186,
};
const icon = String.fromCodePoint(map.$icon);
const words = createFontStack(inter, icons);

<Text font={icons} style={{ fontSize: $size, color: gold }}>
  {icon}
</Text>
<Text
  font={words}
  position={[0, -7, 0]}
  style={{ fontSize: 1.1 }}
>
  {'Set ' + icon + ' in a sentence'}
</Text>`,
      covers: '',
    },
    {
      slug: 'glyph-map',
      title: 'Glyph map',
      summary: 'Use `--glyph-map` to export a JSON map of glyph names to code points when baking an icon font.',
      use: 'Writing map.rocket in your code, not a number nobody remembers.',
      note: 'Names come from the font. Two code points with one name stop the bake, so list the ones you want.',
      params: [n('pick', 15, 0, 25, 1)],
      show: /glyph-map|map\.rocket/gu,
      code: `// npx glyph bake
//   --input  icons.ttf
//   --output icons.font.glb
//   --unicodes U+F001,U+F004,U+F135
//   --glyph-map icons.json
//   --slug

import map from './icons.json';

const rocket = String.fromCodePoint(map.rocket);
label.text = rocket;`,
      demo: `const all = [0xf001, 0xf004, 0xf005, 0xf013, 0xf015, 0xf030, 0xf04b, 0xf04c, 0xf06c, 0xf06d, 0xf084, 0xf0c2, 0xf0e0, 0xf0e7, 0xf0f3, 0xf135, 0xf13d, 0xf14e, 0xf185, 0xf186, 0xf1d8, 0xf1fc, 0xf2dc, 0xf3a5, 0xf52d, 0xf6fc];
{all.map((one, i) => (
  <Text
    key={i}
    font={icons}
    position={[1 + (i % 7) * 2, -0.9 - Math.floor(i / 7) * 2.1, 0]}
    constraints={{ anchor: { x: 'center', y: 'middle' } }}
    style={{ fontSize: i === $pick ? 1.9 : 1.2, color: i === $pick ? gold : silver }}
  >
    {String.fromCodePoint(one)}
  </Text>
))}`,
      covers: '',
    },
    {
      slug: 'subset',
      title: 'Subset',
      summary: 'Use `--unicodes` to choose the characters a baked font needs to cover.',
      use: 'Fast first loads, and fonts with thousands of characters.',
      note: 'A character you left out is drawn as an empty box, and missingGlyphCount counts it.',
      params: [n('last', 0x6d, 0x61, 0x7a, 1)],
      show: /unicodes/gu,
      code: `// npx glyph bake
//   --input  Serif.ttf
//   --output serif.font.glb
//   --unicodes U+0061-007A,U+0020
//   --slug

label.text = 'abc 123';
label.measure().missingGlyphCount; // 3`,
      demo: `{'abcdefghijklmnopqrstuvwxyz'.split('').map((letter, i) => (
  <Text key={i} font={serif} position={[(i % 7) * 2, 0.2 - Math.floor(i / 7) * 2.2, 0]} style={{ fontSize: 1.7, color: i + 97 > $last ? silver : gold, opacity: i + 97 > $last ? 0.16 : 1 }}>{letter}</Text>
))}`,
      covers: '',
    },
    {
      slug: 'transfer',
      title: 'Send to a worker',
      summary: 'Pass a loaded font’s data to a worker so it can use the font without fetching the asset again.',
      use: 'Laying text out, or drawing it, away from the page.',
      note: 'The worker starts its own engine, so call glyph.init() there too. Your copy stays good.',
      params: [n('speed', 1, 0.2, 3)],
      code: `// On the page
const [font, buffers] = await Inter.clone();
worker.postMessage(font, buffers);

// In the worker
onmessage = async ({ data }) => {
  await glyph.init();
  const Inter = glyph.fontFace(data, { format: msdf });
  await Inter.load();
};`,
      demo: `const beat = (time * $speed) % 4;
const go = Math.min(1, Math.max(0, beat - 0.7) * 0.7);
const slide = go * go * (3 - 2 * go);
<Shape path={path('M0 0V8')} position={[7, -0.4, 0]} fill={null} stroke={silver} strokeWidth={0.06} strokeDash={[0.3, 0.3]} />
<Text font={serif} position={[1, -1, 0]} style={{ fontSize: 6.4 }}>a</Text>
<Text font={serif} position={[1 + slide * 8, -1, Math.sin(slide * 3.14159) * 1.6]} style={{ fontSize: 6.4, color: gold, opacity: Math.min(1, beat * 3, (4 - beat) * 3) }}>a</Text>`,
      covers: '',
    },
  ],
};
