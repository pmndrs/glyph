import { n, type IslandData } from './kinds.js';

export const engine: IslandData = {
  slug: 'engine',
  title: 'Engine',
  about: 'Integrate your own renderer using Glyph’s engine, raster formats, shaders, and buffer update contracts.',
  drawing: 'observatory',
  exhibits: [
    {
      slug: 'lifecycle',
      title: 'Start and shape',
      summary:
        'Call `glyph.init()` before using the engine. In your own render loop, call `glyph.shape()` to process changes.',
      use: 'Any loop you run yourself.',
      note: 'React, Vue and PixiJS call shape() for you.',
      params: [],
      code: `import { glyph } from '@pmndrs/glyph';

await glyph.init();

function frame() {
  label.text = String(score);
  glyph.shape();
  renderer.render(scene, camera);
}`,
      demo: `<Text font={black} style={{ fontSize: 4.4, color: gold }}>{String(Math.floor(time * 24) % 1000).padStart(3, '0')}</Text>`,
      covers: '',
    },
    {
      slug: 'tsl',
      title: 'TSL shaders',
      summary: 'Use Glyph’s TSL shader functions to evaluate built-in glyph formats in your own Three.js pipeline.',
      use: 'Your own batching and layout with Glyph’s coverage.',
      note: 'You supply the instance data. The core entry describes its layout.',
      params: [n('size', 7, 2, 11, 0.1)],
      code: `import {
  bitmapShader,
  msdfShader,
  slugShader,
} from '@pmndrs/glyph/shaders/tsl';

const { position, coverage, color } =
  slugShader(instance, resources);

material.positionNode = position;
material.colorNode = color;
material.opacityNode = coverage;`,
      demo: `<Text font={serif} style={{ fontSize: $size }}>S</Text>`,
      covers: 'shaders/tsl#bitmapShader shaders/tsl#decorationShader shaders/tsl#msdfShader shaders/tsl#slugShader',
    },
    {
      slug: 'typegpu-shaders',
      title: 'TypeGPU shaders',
      summary: 'Use the TypeGPU shader functions with resource readers for your own buffers and textures.',
      use: 'Pipelines written with TypeGPU.',
      note: 'Fill the slots with functions that read your own buffers and textures.',
      params: [n('size', 7, 2, 11, 0.1)],
      code: `import {
  slugRender,
  slugBandCurveTexelSlot,
  slugHeaderTexelSlot,
} from '@pmndrs/glyph/shaders/typegpu';

const pipeline = root
  .with(slugHeaderTexelSlot, readHeader)
  .with(slugBandCurveTexelSlot, readCurve)
  .createRenderPipeline({ vertex, fragment });`,
      demo: `<Text font={serif} style={{ fontSize: $size, color: gold }}>W</Text>`,
      covers: 'shaders/typegpu#*',
    },
    {
      slug: 'config',
      title: 'Config',
      summary: 'Use `defineGlyphConfig()` to connect Glyph’s layout data and updates to your renderer.',
      use: 'Bringing Glyph to an engine it does not know.',
      note: 'packages/glyph-example-renderer in the Glyph repository is a small one that works. Start from it.',
      params: [],
      code: `import { defineGlyphConfig, resourceLease } from
  '@pmndrs/glyph/core';

export const MyConfig = defineGlyphConfig({
  schema: MySchema,
  fonts: { default: 'slug', formats: { slug } },
  encode: ({ ids }) => ({ descriptor: describe(ids) }),
  resolve: ({ resourceName, payload }) =>
    resourceLease(upload(resourceName, payload), free),
  renderer: () => ({ decode, syncTransforms, dispose }),
  root: { create },
});`,
      demo: `{['schema', 'encode', 'resolve', 'decode'].map((step, i) => <Text key={i} font={mono} position={[0, -i * 2.1, 0]} style={{ fontSize: 1.5, color: Math.floor(time) % 4 === i ? gold : silver }}>{step}</Text>)}`,
      covers: 'core#defineGlyphConfig core#defineGlyphSchema core#resourceLease core#id',
    },
    {
      slug: 'codec',
      title: 'Codecs',
      summary: 'Define how the engine packs per-glyph data into the buffers your renderer reads.',
      use: 'Packing instance data the way your shaders want it.',
      note: 'The program runs inside the engine, so nothing is copied glyph by glyph in JavaScript.',
      params: [],
      code: `import { defineCodecBuffers, id, techniqueProgram } from
  '@pmndrs/glyph/core';

const buffers = defineCodecBuffers({
  place: {
    id: id.buffer('my-place'),
    scalar: 'f32',
    lanes: ['x', 'y', 'size'],
  },
});`,
      demo: `{Array.from({ length: 40 }, (_, i) => <Shape key={i} path={path((pen) => pen.rect(0, 0, 1.1, 1.1, 0.1))} position={[(i % 10) * 1.36, -Math.floor(i / 10) * 1.6, 0]} fill={i % 3 === Math.floor(time * 2) % 3 ? gold : silver} fillOpacity={0.5} />)}`,
      covers:
        'core#codecProgram core#compileCodec core#createCodecProgram core#createDecorationCodecProgram core#createRasterCodecProgram core#defineCodecBuffers core#schemaCodecBuffers core#normalizeCodecCapabilitySet core#techniqueProgram core#f32 core#u32 three#threeCodecAbi',
    },
    {
      slug: 'format',
      title: 'A format of your own',
      summary: 'Use `defineRasterFormat()` to declare a baked glyph representation and link it to its rendering codec.',
      use: 'Voxel, stitched or hatched letters that are data, not a filter.',
      note: 'packages/glyph-example-raster in the Glyph repository is a complete one that works.',
      params: [],
      code: `import { defineRasterFormat, registerRasterCodec } from
  '@pmndrs/glyph/core';
import { defineRasterBaker } from '@pmndrs/glyph/baker';

export const voxel = defineRasterFormat({
  id: 'me.voxel',
  kind: 'voxel',
  extension: 'ME_font_voxel',
  version: 0,
  // how to read, own and free its data
});`,
      demo: `<Text ref={v} font={black} visible={false} style={{ fontSize: 7 }}>V</Text>
const letter = outline(v, 0, 7);
{Array.from({ length: 196 }, (_, i) => [(i % 14) * 0.5, Math.floor(i / 14) * 0.5]).filter(([x, y]) => letter.contains(x, y - 6)).map(([x, y], i) => <Shape key={i} path={path((pen) => pen.rect(-0.2, -0.2, 0.4, 0.4))} position={[x + 2, -y - 1, 0]} fill={i % 4 ? silver : gold} />)}`,
      covers:
        'core#defineRasterFormat core#registerRasterCodec core#isRasterCodec core#defineRasterResourceId core#defineTechniqueSchema core#defineTechniqueGeometryKind core#definePortableVertexSemantic core#compileRasterFont core#readCompiledRasterFont baker#defineRasterBaker three#registerThreeRasterProgram',
    },
    {
      slug: 'resources',
      title: 'Resources',
      summary: 'Declare the textures and buffers a format needs so the renderer can bind them.',
      use: 'Renderers that upload Glyph’s data themselves.',
      note: 'The list is closed: buffer, texture, texture-array, geometry and group.',
      params: [],
      code: `import {
  portableResourceKinds,
  portableTextureFormats,
  portableTopologies,
} from '@pmndrs/glyph/core';`,
      demo: `{core.portableResourceKinds.map((kind, i) => <Text key={i} font={mono} position={[0, -i * 1.7, 0]} style={{ fontSize: 1.2, color: i % 2 ? silver : gold }}>{kind}</Text>)}`,
      covers:
        'core#assertPortableResource core#portableResourceKinds core#portableTextureFormats core#portableTopologies',
    },
    {
      slug: 'built-in',
      title: 'Built-in formats',
      summary: 'Import the Bitmap, MSDF, and Slug layout constants when reading built-in raster data.',
      use: 'Renderers that share Glyph’s baked fonts.',
      note: 'Import the numbers. Copying them means they can fall out of step.',
      params: [n('size', 22, 8, 64, 1)],
      code: `import {
  MSDF_EM_SIZE,
  MSDF_PIXEL_RANGE,
  selectBitmapStrikePpem,
} from '@pmndrs/glyph/core';

const strikes = [{ ppem: 16 }, { ppem: 32 }];
selectBitmapStrikePpem(strikes, $size, 1);`,
      demo: `const strike = core.selectBitmapStrikePpem([{ ppem: 16 }, { ppem: 32 }], $size, 1);
<Text font={black} style={{ fontSize: 4 }}>{String(strike)}</Text>
<Text font={inter} position={[0, -5, 0]} style={{ fontSize: 1, color: gold }}>{'pixels, for type at $size'}</Text>`,
      covers:
        'core#bitmapSchema core#bitmapCodec core#selectBitmapStrikePpem core#msdfSchema core#msdfCodec core#msdfBakedPages core#MSDF_EM_SIZE core#MSDF_PIXEL_RANGE core#MSDF_GLYPH_RECORD_STRIDE core#MSDF_GLYPH_TABLE_STRIDE core#MSDF_GLYPH_TABLE_LAYER_STEP core#slugSchema core#slugCodec core#SLUG_GLYPH_RECORD_STRIDE core#SLUG_GLYPH_TABLE_STRIDE core#SLUG_PLANE_UNITS_PER_EM core#SlugBandResidency core#SLUG_RESIDENT_BAND_CURVE_WIDTH core#decorationSchema',
    },
    {
      slug: 'placements',
      title: 'Placements',
      summary: 'Use `createGlyphPlacements()` to read glyph, word, and line positions from one layout snapshot.',
      use: 'Effects that treat a word as a unit.',
      note: 'It is a snapshot. Make a new one after the text changes.',
      params: [n('lift', 0.8, 0, 2)],
      code: `import { createGlyphPlacements } from
  '@pmndrs/glyph/core';

const placed = createGlyphPlacements(
  text.glyphs(), text.text, x, y, [],
);
for (const word of placed.words) lift(word);`,
      demo: `{['Each', 'word', 'moves'].map((word, i) => <Text key={i} font={serif} position={[i * 4.8, -2 + Math.sin(time * 2 + i) * $lift, 0]} style={{ fontSize: 1.9, color: i % 2 ? gold : white }}>{word}</Text>)}`,
      covers: 'core#createGlyphPlacements',
    },
    {
      slug: 'prepare',
      title: 'Prepare',
      summary: 'Call `prepare()` after a batch of text changes to compute layouts before measuring them.',
      use: 'Reading many texts at once: prepare them all, then measure.',
      note: 'measure() prepares its own text, so a hundred of them are a hundred trips. prepare() makes it one.',
      params: [n('size', 1.5, 0.6, 1.9)],
      show: /prepare|measure/gu,
      code: `const words = ['Set', 'every', 'word', 'then ask', 'once'];
const labels = words.map((text, i) =>
  three.createText({
    font: serif,
    text,
    style: { fontSize: $size, color: i % 2 ? white : gold },
  }),
);
scene.add(...labels);

glyph.prepare();
const widths = labels.map((label) => label.measure().width);
const widest = Math.max(...widths);

function frame(time) {
  labels.forEach((label, i) => {
    const slide = 0.5 + 0.5 * Math.sin(time * 1.4 + i * 0.5);
    const x = slide * (widest - widths[i]);
    label.position.set(x, -i * $size * 1.15, 0);
  });
}`,
      covers: '',
    },
    {
      slug: 'plan',
      title: 'What is sent',
      summary: 'Read buffer updates and the display list in `decode()` to apply a frame plan to your renderer.',
      use: 'Writing a renderer, or seeing why one changed letter is cheap.',
      note: 'The view is on loan. Copy what you need before decode() returns.',
      params: [],
      code: `function decode({ updates, displayList }) {
  for (const patch of updates.patches) {
    if (patch.kind === 'write') upload(patch);
  }
  if (displayList.kind === 'replace') {
    draws = displayList.value.children.map(makeDraw);
  }
  return commit(draws);
}`,
      demo: `const count = Math.floor(time * 5) + 99960;
const since = (time * 5) % 1;
{String(count).padStart(6, '0').split('').map((digit, i) => {
  const step = 10 ** (5 - i);
  const age = ((count % step) + since) / 5;
  return <Text key={i} font={mono} position={[i * 2.35, -1.4, Math.max(0, 0.5 - age) * 1.6]} style={{ fontSize: 3.6, color: age < 0.4 ? gold : silver, opacity: age < 0.4 ? 1 : 0.5 }}>{digit}</Text>;
})}`,
      covers: '',
    },
    {
      slug: 'roots',
      title: 'Roots',
      summary: 'Use a separate named root for each scene whose text should be prepared and drawn independently.',
      use: 'A second scene, or a clock beside a thousand still labels.',
      note: 'One root belongs to one scene. Text added to another scene needs a root of its own.',
      params: [n('swing', 0.9, 0, 1.4)],
      show: /three\('hud'\)|hudScene|textCount/gu,
      code: `const sign = three.createText({
  font: Black,
  text: 'WORLD',
});
scene.add(sign);

const hud = three('hud');
const score = hud.createText({
  font: Code,
  text: '01200',
});
hudScene.add(score);

hud.textCount; // 1
hud.gpuBytes;`,
      demo: `<group position={[7, -5.2, 0]} rotation={[0, Math.sin(time * 1.1) * $swing, 0]}>
  <Text font={black} constraints={{ anchor: { x: 'center', y: 'middle' } }} style={{ fontSize: 3.2 }}>WORLD</Text>
</group>
<Text font={mono} position={[0, -0.9, 0]} style={{ fontSize: 1.3, color: gold }}>{String(1200 + Math.floor(time * 3) * 10).padStart(6, '0')}</Text>`,
      covers: '',
    },
  ],
};
