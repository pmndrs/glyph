import { type IslandData } from './kinds.js';

const hello = (words: string, tone = 'white'): string =>
  `<Text font={black} position={[0, -1, 0]} style={{ fontSize: 2.6, color: ${tone} }}>${words}</Text>
<Shape path={path('M0 0H12.5')} position={[0, -4.6, 0]} fill={null} stroke={gold} strokeWidth={0.12} strokeEnd={0.5 + 0.5 * Math.sin(time)} />`;

export const frameworks: IslandData = {
  slug: 'frameworks',
  title: 'Frameworks',
  about: 'Render Glyph text in Three.js, React Three Fiber, TresJS, TypeGPU, or PixiJS 3D.',
  drawing: 'gate',
  exhibits: [
    {
      slug: 'react',
      title: 'React',
      summary: 'Place `Text` inside a `GlyphProvider` in your React Three Fiber canvas.',
      use: 'Any @react-three/fiber scene on WebGPURenderer.',
      note: 'Children are the words. Every other setting is a prop.',
      params: [],
      code: `import { GlyphProvider, Text } from '@pmndrs/glyph/react';

<GlyphProvider
  handle="hud"
  fontFaces={{ Inter: '/fonts/Inter.font.glb' }}
>
  <Text font="Inter" style={{ fontSize: 0.5 }}>
    Hello, HUD
  </Text>
</GlyphProvider>`,
      demo: hello('Hello, HUD'),
      covers: 'react#GlyphProvider',
    },
    {
      slug: 'hooks',
      title: 'Font hooks',
      summary: 'Use a font hook such as `useSlug()` inside `Suspense` to wait for a baked font before rendering text.',
      use: 'Fonts that belong to one component, or loaded ahead with preload.',
      note: 'Preload at the top of the file, so the load starts before the first render.',
      params: [],
      code: `import { Text, useSlug } from '@pmndrs/glyph/react';

useSlug.preload('/fonts/Inter.font.glb');

function Label() {
  const inter = useSlug('/fonts/Inter.font.glb');
  return <Text font={inter}>Loaded</Text>;
}`,
      demo: hello('Loaded'),
      covers: 'react#useFont react#useSlug react#useMsdf react#useBitmap',
    },
    {
      slug: 'boundary',
      title: 'Error boundary',
      summary: 'Wrap a text subtree in `GlyphErrorBoundary` to handle its errors inside the React canvas.',
      use: 'Text built from what people type.',
      note: 'Put it inside the canvas, around the text.',
      params: [],
      code: `import { GlyphErrorBoundary, Text } from
  '@pmndrs/glyph/react';

<GlyphErrorBoundary
  fallback={(error, reset) => <Broken onRetry={reset} />}
>
  <Text font="Inter">{typed}</Text>
</GlyphErrorBoundary>`,
      demo: hello('Still here', 'gold'),
      covers: 'react#GlyphErrorBoundary',
    },
    {
      slug: 'vue',
      title: 'Vue',
      summary: 'Use `GlyphProvider` and `Text` to render text declaratively inside `TresCanvas`.',
      use: 'Any TresJS scene on WebGPURenderer.',
      note: 'Give TresCanvas a WebGPURenderer. The classic WebGL one is not supported.',
      params: [],
      code: `import { GlyphProvider, Text } from '@pmndrs/glyph/vue';

<GlyphProvider
  handle="hud"
  :font-faces="{ Inter: '/fonts/Inter.font.glb' }"
>
  <Text font="Inter">Hello, Tres</Text>
</GlyphProvider>`,
      demo: hello('Hello, Tres'),
      covers: 'vue#GlyphProvider vue#useFont vue#preloadFont vue#clearFont',
    },
    {
      slug: 'typegpu',
      title: 'TypeGPU',
      summary: 'Use the TypeGPU integration to draw Glyph text inside a WebGPU render pass you own.',
      use: 'Engines and tools built straight on WebGPU.',
      note: 'Use an sRGB target. Glyph writes linear colour.',
      params: [],
      code: `import { defineTypeGpuConfig } from
  '@pmndrs/glyph/typegpu';

const surface = glyph.handle(
  'surface',
  defineTypeGpuConfig({ root, format }),
);

glyph.shape();
surface.draw(pass, { width, height });`,
      demo: hello('Your pass'),
      covers: 'typegpu#defineTypeGpuConfig',
    },
    {
      slug: 'three-typegpu',
      title: 'Three with TypeGPU',
      summary: 'Import the Three.js integration backed by TypeGPU shaders for your scene.',
      use: 'Mixing Glyph with TypeGPU functions in one material.',
      note: 'It has every name of the Three entry. Change the import and nothing else.',
      params: [],
      code: `import { ThreeConfig } from
  '@pmndrs/glyph/three/typegpu';

const three = glyph.handle('main', ThreeConfig);`,
      demo: hello('Same names'),
      covers: 'three/typegpu#registerThreeRasterProgram three/typegpu#threeCodecAbi',
    },
    {
      slug: 'pixi',
      title: 'PixiJS 3D',
      summary: 'Use `Pixi3DConfig` to create text and add it to a PixiJS 3D container.',
      use: 'Games already built on PixiJS.',
      note: 'Experimental. It has no TextGroup, and text casts no shadow yet.',
      params: [],
      code: `import { Pixi3DConfig } from '@pmndrs/glyph/pixi3d';

const pixi3d = glyph.handle('main', Pixi3DConfig);
const label = pixi3d.createText({
  font: Inter,
  text: 'Hello, PixiJS',
  style: { fontSize: 0.5 },
});
view.root.addChild(label);`,
      demo: hello('Hello, Pixi'),
      covers:
        'pixi3d#Pixi3DConfig pixi3d#Pixi3DText pixi3d#Pixi3DTextSnapshot pixi3d#TextOffsetError pixi3d#definePixi3DConfig',
    },
    {
      slug: 'pixi-react',
      title: 'PixiJS with React',
      summary: 'Mount `GlyphProvider` and `Text` inside a PixiJS 3D React application.',
      use: 'Scenes built with @pixi/react 9.',
      note: 'Put error boundaries inside <Application>.',
      params: [],
      code: `import { GlyphProvider, Text } from
  '@pmndrs/glyph/pixi3d/react';

<GlyphProvider
  handle="hud"
  fontFaces={{ Inter: '/fonts/Inter.font.glb' }}
>
  <Text font="Inter">Hello, HUD</Text>
</GlyphProvider>`,
      demo: hello('Hello, HUD'),
      covers:
        'pixi3d/react#GlyphProvider pixi3d/react#Text pixi3d/react#useBitmap pixi3d/react#useFont pixi3d/react#useMsdf pixi3d/react#useSlug',
    },
    {
      slug: 'pixi-material',
      title: 'PixiJS material',
      summary: 'Pass shader bits through `extraBits` on `Pixi3DTextMaterial` to customise text shading.',
      use: 'Per-letter colour and movement in a PixiJS scene.',
      note: 'If a bit moves letters, state how far with boundsPadding, or culling will be wrong.',
      params: [],
      code: `import { Pixi3DTextMaterial } from
  '@pmndrs/glyph/pixi3d';

label.material = new Pixi3DTextMaterial({
  extraBits: [wave],
  boundsPadding: 0.2,
});`,
      demo: hello('Your bits', 'gold'),
      covers:
        'pixi3d#Pixi3DTextMaterial pixi3d#createGlyphSlugBit pixi3d#createGlyphSlugBits pixi3d#glyphBitmapBit pixi3d#glyphMsdfBit pixi3d#bitmapGlsl pixi3d#bitmapWgsl pixi3d#msdfFragmentGlsl pixi3d#msdfGlsl pixi3d#msdfWgsl pixi3d#slugFragmentGlsl pixi3d#slugGlsl pixi3d#slugWgsl',
    },
  ],
};
