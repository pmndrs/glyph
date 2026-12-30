import { n, type IslandData } from './kinds.js';

const install = 'npm i @pmndrs/glyph@canary three';

export const project: IslandData = {
  slug: 'project',
  title: 'Project',
  drawing: 'scaffold',
  about: 'Install Glyph, test layout without a renderer, and diagnose integration or migration issues.',
  exhibits: [
    {
      slug: 'install',
      title: 'Install',
      summary: 'Install `@pmndrs/glyph`, bake a font, and load the asset in your renderer integration.',
      use: 'Try the 0.2 canary before release. Once 0.2 is published, install @pmndrs/glyph@0.2.',
      note: 'It needs WebGPURenderer, which also runs on WebGL 2. The older WebGLRenderer will not do.',
      params: [],
      code: `// ${install}
// npx glyph bake --input Inter.ttf --output public/Inter.font.glb --msdf

import { glyph, msdf } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

await glyph.init();
const url = '/Inter.font.glb';
const Inter = glyph.fontFace(url, { format: msdf });
await Inter.load();

const three = glyph.handle('main', ThreeConfig);
scene.add(three.createText({ font: Inter, text: 'Hello' }));`,
      demo: `const line = '${install}';
const at = time % 6;
const typed = Math.min(line.length, Math.floor(at * 15));
const up = Math.min(1, Math.max(0, at - 2.6) * 1.6);
const ease = 1 - (1 - up) * (1 - up) * (1 - up);
<Text ref={said} font={mono} position={[0, -0.4, 0]} style={{ fontSize: 0.78, color: silver }}>{line.slice(0, typed) || ' '}</Text>
<Shape path={path((pen) => pen.rect(0, 0, 0.5, 1.1))} position={[typed === 0 ? 0 : said.measure().width + 0.15, -0.5, 0]} fill={lime} fillOpacity={Math.sin(time * 6) > -0.2 ? 1 : 0} />
<Text font={black} position={[0, -3 - (1 - ease) * 1.2, 0]} style={{ fontSize: 4.8, color: gold, opacity: ease }}>Hello</Text>`,
      covers: '',
    },
    {
      slug: 'typescript',
      title: 'TypeScript',
      summary: 'Use the `Text` type parameter to describe the raster format of the text’s font.',
      use: 'Functions that take one kind of text and refuse the rest before you run them.',
      note: 'For any text at all, write Text<RasterFormatMetadata>.',
      params: [],
      code: `import type { msdf, slug } from '@pmndrs/glyph';
import type { Text } from '@pmndrs/glyph/three';

function carve(title: Text<typeof slug>) {
  title.text = 'Cut in stone';
}

carve(three.createText({ font: Serif.slug, text: '' }));

// @ts-expect-error An MSDF text does not fit.
carve(three.createText({ font: Serif.msdf, text: '' }));`,
      demo: `const beat = time % 6;
const fits = beat < 3;
const word = fits ? 'slug' : 'msdf';
const go = Math.min(1, (beat % 3) * 1.1);
const push = 1 - (1 - go) * (1 - go);
const shake = fits || beat < 4 || beat > 4.7 ? 0 : Math.sin(time * 40) * 0.12;
const away = fits ? 0 : 3.3 + shake;
<Text ref={slot} font={serif} visible={false} style={{ fontSize: 5 }}>slug</Text>
const g = slot.glyphs();
{Array.from(g.glyphIds).map((id, i) => (
  <Shape
    key={i}
    path={path((pen) => g.outlineAt(i).flat().forEach((c) =>
      pen.moveTo(c[0] * 5, c[1] * 5).quadTo(c[2] * 5, c[3] * 5, c[4] * 5, c[5] * 5)))}
    position={[g.x[i] + 1, -6.2, 0]}
    fill={null}
    stroke={fits && go === 1 ? gold : silver}
    strokeWidth={0.07}
    strokeCap="round"
  />
))}
<Text font={serif} position={[1, 4.8 - push * (6.55 - away), 0]} style={{ fontSize: 5, color: fits ? gold : pink, opacity: Math.min(1, (3 - (beat % 3)) * 3, (beat % 3) * 4) }}>{word}</Text>`,
      covers: '',
    },
    {
      slug: 'testing',
      title: 'Testing',
      summary: 'Use `measure()` in a Node test to assert layout properties such as line count and width.',
      use: 'Labels that must fit, lines that must not wrap.',
      note: 'Check lines, counts and relations. Exact widths change when you bake the font again.',
      params: [n('width', 9, 4, 14, 0.1)],
      show: /measure\(\)|assert\./gu,
      code: `const file = await readFile('Inter.font.glb');
await glyph.init();
const Inter = glyph.fontFace(new Blob([file]), {
  format: msdf,
});
await Inter.load();

const three = glyph.handle('test', ThreeConfig);
const label = three.createText({
  font: Inter,
  text: 'Will it fit?',
  style: { fontSize: 2.6 },
  constraints: { width: { mode: 'at-most', size: $width } },
});

const { lineCount, width } = label.measure();
assert.equal(lineCount, 2);
assert.ok(width <= $width);`,
      demo: `<Text ref={label} font={inter} constraints={{ width: { mode: 'at-most', size: $width } }} style={{ fontSize: 2.6, lineHeight: 1.1 }}>Will it fit?</Text>
const { lineCount, height } = label.measure();
const passed = lineCount === 2;
<Shape path={path('M0 0.4V8.6')} position={[$width, 0.4, 0]} fill={null} stroke={silver} strokeWidth={0.05} />
<Shape path={passed ? path('M0 1L0.9 2L2.6 0') : path('M0 0L2 2M2 0L0 2')} position={[0, -height - 0.7, 0]} fill={null} stroke={passed ? lime : pink} strokeWidth={0.36} strokeCap="round" strokeEnd={Math.min(1, (time * 0.8) % 2.4)} />`,
      covers: '',
    },
    {
      slug: 'speed',
      title: 'Speed',
      summary:
        'Animate `position` or `color` to reuse layout. Changes to content, size, or width can require new layout.',
      use: 'Anything that changes in every frame.',
      note: 'A new size, width or string does lay it out. Keep those out of the loop where you can.',
      params: [n('lift', 0.4, 0, 1)],
      show: /position|color:|\.color\b/gu,
      code: `const lit = Math.floor(time * 12) % 48;

<TextGroup>
  {Array.from({ length: 48 }, (_, i) => (
    <Text
      key={i}
      font={inter}
      position={[
        (i % 6) * 2.4,
        -0.4 - Math.floor(i / 6),
        Math.sin(time * 2 + (i % 6)) * $lift,
      ]}
      style={{ fontSize: 0.7, color: i === lit ? gold : silver }}
    >
      {['quick', 'light', 'ready'][i % 3]}
    </Text>
  ))}
</TextGroup>`,
      covers: '',
    },
    {
      slug: 'trouble',
      title: 'Nothing there',
      summary: 'When text is missing, check engine initialization, `commitState()`, and `missingGlyphCount`.',
      use: 'An empty screen and no error.',
      note: 'Text hangs below its position. At the top edge of the view it may be drawn just out of sight.',
      params: [],
      code: `glyph.initialized;
// false: await glyph.init() first

label.commitState().status;
// 'unbound': it is not in a scene
// 'pending': no frame has drawn it yet

label.measure().missingGlyphCount;
// above 0: the font has no such letters

label.boundingBox;
// far too large or small: check fontSize`,
      demo: `const lens = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  const from = context.paragraphPosition.xy.sub(vec2(7 + Math.sin(time * 0.9) * 5.4, -1.8 + Math.cos(time * 1.7) * 0.9));
  material.colorNode = mix(color(gold), color('#55524d'), step(1.9, length(from)));
  return material;
});
<Text font={black} material={lens} position={[0, -0.8, 0]} style={{ fontSize: 3.3 }}>Where?</Text>
<Shape
  path={path((pen) => pen.ellipse(0, 0, 1.9).moveTo(1.35, 1.35).lineTo(3.1, 3.1))}
  position={[7 + Math.sin(time * 0.9) * 5.4, -2.6 + Math.cos(time * 1.7) * 0.9, 0]}
  fill={null}
  stroke={silver}
  strokeWidth={0.16}
  strokeCap="round"
/>`,
      covers: '',
    },
    {
      slug: 'migrate',
      title: 'From 0.1',
      summary: 'Run the migration command to rename supported APIs and find changes you need to make by hand.',
      use: 'Moving a project from Glyph 0.1 to 0.2.',
      note: 'Bake your fonts again too. Small capitals, tabular figures and the like now have to be asked for.',
      params: [],
      code: `// npm i @pmndrs/glyph@canary
// npx glyph migrate
// npx glyph migrate --write
// npx glyph migrate --json

// 0.1
text.withGlyphs((glyphs) => glyphs.glyphAt(0));
text.breakApart();

// 0.2
text.readGlyphs((glyphs) => glyphs.glyphAt(0));
text.split();`,
      demo: `const beat = time % 4;
const go = Math.min(1, Math.max(0, beat - 1) * 1.4);
const turn = go * go * (3 - 2 * go);
<Text font={black} position={[0, -1, 0]} style={{ fontSize: 5.4 }}>0.</Text>
<Text font={black} position={[6.4, -1 + turn * 2.4, -turn * 3]} style={{ fontSize: 5.4, color: silver, opacity: 1 - turn }}>1</Text>
<Text font={black} position={[6.4, -1 - (1 - turn) * 4, (1 - turn) * 2]} style={{ fontSize: 5.4, color: gold, opacity: turn * Math.min(1, (4 - beat) * 4) }}>2</Text>`,
      covers: '',
    },
  ],
};
