import { n, pick, type IslandData } from './kinds.js';

export const ink: IslandData = {
  slug: 'ink',
  title: 'Ink',
  about: 'Choose a font raster format, add an outline or shadow, or supply a custom text material.',
  drawing: 'lighthouse',
  exhibits: [
    {
      slug: 'formats',
      title: 'Formats',
      summary: 'Slug evaluates curves, MSDF samples a distance texture, and Bitmap uses pre-rendered glyphs.',
      use: 'Slug for large, close or tilted type. MSDF for outlines, shadows and dense pages. Bitmap for fixed pixel sizes.',
      note: 'The type in this scene is all Slug, except in the examples of MSDF and Bitmap.',
      params: [n('size', 2.6, 0.5, 9, 0.1)],
      code: `import { bitmap, msdf, slug } from '@pmndrs/glyph';

const sharp = glyph.fontFace(url, { format: slug });
const quick = glyph.fontFace(url, { format: msdf });
const exact = glyph.fontFace(url, {
  format: bitmap({ strikes: [16, 32] }),
});`,
      demo: `<Text font={serif} style={{ fontSize: $size }}>Slug</Text>
<Text font={code} position={[0, -$size * 1.05, 0]} style={{ fontSize: $size, color: gold }}>MSDF</Text>
<Text font={pixels} position={[0, -$size * 2.05, 0]} style={{ fontSize: $size, color: silver }}>Bitmap</Text>`,
      covers: '#bitmap #msdf #slug',
    },
    {
      slug: 'outline',
      title: 'Outline',
      summary: 'Set `outline` color and width on MSDF text. Width is measured in paragraph units.',
      use: 'Captions over busy pictures.',
      note: 'MSDF fonts draw it. For Slug, stroke the glyph as a Shape.',
      params: [n('width', 0.12, 0, 0.3, 0.01)],
      code: `<Text
  font={code}
  style={{
    fontSize: 4,
    color: '#0d0d0d',
    outline: { color: gold, width: $width },
  }}
>
  Rim
</Text>`,
      covers: '',
    },
    {
      slug: 'drop-shadow',
      title: 'Drop shadow',
      summary: 'Set `shadow` color and offset to draw a drop `shadow` behind MSDF text. No scene light is required.',
      use: 'Lifting a label off its background in a heads-up display.',
      note: 'It is ink, not light. For a real shadow see Cast shadow.',
      params: [n('x', 0.16, -0.4, 0.4, 0.01), n('y', 0.16, -0.4, 0.4, 0.01)],
      code: `<Text
  font={code}
  style={{
    fontSize: 4,
    shadow: { color: '#e8b64c', offset: [$x, $y] },
  }}
>
  Lift
</Text>`,
      covers: '',
    },
    {
      slug: 'cast-shadow',
      title: 'Cast shadow',
      summary: 'Enable `castShadow` on the text and a light, then enable `receiveShadow` on the target surface.',
      use: 'Type that belongs to a room rather than floating over it.',
      note: 'Enable renderer shadows in the complete example. The text and light need castShadow, and the target surface needs receiveShadow.',
      params: [n('sun', -28, -90, 90, 1), n('height', 1.6, 0, 5)],
      show: /castShadow/gu,
      code: `<directionalLight
  castShadow
  position={[$sun, 40, 60]}
/>
<Text
  font={black}
  castShadow
  position={[0, -2, $height]}
  style={{ fontSize: 5, color: gold }}
>
  Lift
</Text>`,
      covers: '',
    },
    {
      slug: 'material',
      title: 'Text material',
      summary: 'Use `defineTextMaterial()` to customise how a Three.js material shades glyphs.',
      use: 'Gradients, lit type, dissolves, anything TSL can write.',
      note: 'Start from createDefaultMaterial() and change only what you need.',
      params: [n('speed', 1, 0, 4, 0.1)],
      show: /colorNode/gu,
      code: `const wave = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  const run = context.paragraphPosition.x.mul(0.5);
  material.colorNode = mix(
    color(gold),
    color(white),
    sin(run.add(time.mul($speed))).mul(0.5).add(0.5),
  );
  return material;
});

<Text font={black} material={wave} style={{ fontSize: 4 }}>
  Wave
</Text>`,
      covers: 'three#defineTextMaterial three/typegpu#defineTextMaterial',
    },
    {
      slug: 'pixel-snapping',
      title: 'Pixel snapping',
      summary: 'Enable `pixelSnapping` to align flat Bitmap text to screen pixels.',
      use: 'Small interface text that must look the same every time.',
      note: 'For flat, unrotated Bitmap text only. It makes moving text step.',
      params: [n('size', 1.2, 0.6, 1.8)],
      show: /pixelSnapping|pixel-snapping/gu,
      code: `<Text
  font={pixels}
  pixelSnapping
  style={{ fontSize: $size }}
>
  Exactly on the grid
</Text>`,
      covers: '',
    },
    {
      slug: 'ladder',
      title: 'Every size',
      summary: 'Reuse a baked font at different font sizes. Bitmap scales from the strikes available in the font.',
      use: 'Picking a format: look at the smallest line and the largest.',
      note: 'Slug and MSDF hold at any size. Bitmap is only itself at the sizes it was baked at.',
      params: [pick('font', 'serif', 'serif', 'code', 'pixels')],
      show: /font/gu,
      code: `{[0.35, 0.55, 0.85, 1.3, 2, 3].map((size, i) => (
  <Text
    key={i}
    font={$font}
    position={[0, 0.8 - size * 2.2, 0]}
    style={{ fontSize: size }}
  >
    Hamburg
  </Text>
))}`,
      covers: '',
    },
    {
      slug: 'strikes',
      title: 'Strikes',
      summary: 'Bake Bitmap strikes at the pixel sizes you need. Each strike stores glyph coverage at that size.',
      use: 'Pixel fonts, consoles, small text that must be exact.',
      note: 'Set bitmapFilter to nearest in the handle’s config to keep the dots square when they grow.',
      params: [n('ratio', 8, 4, 16, 0.5)],
      show: /rasterPixelRatio|raster-pixel-ratio/gu,
      code: `<Text
  font={pixels}
  rasterPixelRatio={$ratio}
  style={{ fontSize: 2.6 }}
>
  Dot by dot
</Text>
<Text
  font={pixels}
  position={[0, -3.6, 0]}
  style={{ fontSize: 1.5, color: gold }}
>
  {$ratio * 2.6 < 20 ? '16 dots' : $ratio * 2.6 < 28 ? '24 dots' : '32 dots'}
</Text>`,
      covers: '',
    },
    {
      slug: 'msdf',
      title: 'Inside MSDF',
      summary: 'MSDF stores distances to glyph edges in a texture. The shader uses them to resolve edges and outlines.',
      use: 'Outlines, shadows, glows and soft edges, in the draw that fills the letter.',
      note: 'The distances stop 4 dots from the edge, and corners soften far above the baked size.',
      params: [
        pick('distance', 'trueDistance', 'trueDistance', 'fillDistance'),
        n('edge', 0, -0.4, 0.4, 0.01),
        n('soft', 0.01, 0.01, 0.3, 0.01),
      ],
      show: /const (?:far|fill|ring|line)\b|Node =/gu,
      code: `const field = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  if (context.kind !== 'glyph') return material;
  if (context.format !== 'pmndrs.msdf') return material;
  const far = context.shader.$distance;
  const fill = smoothstep($edge - $soft, $edge + $soft, far);
  const ring = abs(fract(far.mul(8)).sub(0.5));
  const line = smoothstep(0.08, 0.18, ring).oneMinus();
  material.colorNode = mix(color(silver), color(gold), fill);
  material.opacityNode = max(fill.mul(0.35), line);
  return material;
});

<Text
  font={code}
  material={field}
  position={[2.4, 1.4, 0]}
  style={{ fontSize: 11 }}
>
  R
</Text>`,
      covers: '',
    },
    {
      slug: 'slug',
      title: 'Inside Slug',
      summary: 'Slug groups outline curves into bands so the shader checks fewer curves per pixel.',
      use: 'Seeing why a letter with more curves costs more to draw.',
      note: 'There is no picture to run out of, so a letter can fill the screen and stay sharp.',
      params: [n('band', 0.45, 0, 1, 0.01), n('bands', 8, 2, 16, 1)],
      show: /outlineAt|const (?:top|within)\b/gu,
      code: `<Text ref={text} font={serif} visible={false} style={{ fontSize: 9 }}>
  R
</Text>
const curves = text.glyphs().outlineAt(0).flat();
const top = -6.2 + $band * 6.4;
const within = (c) =>
  Math.min(c[1], c[3], c[5]) * 9 < top + 6.4 / $bands &&
  Math.max(c[1], c[3], c[5]) * 9 > top;
{curves.map((curve, i) => (
  <Shape
    key={i}
    path={path((pen) => pen
      .moveTo(curve[0] * 9, curve[1] * 9)
      .quadTo(curve[2] * 9, curve[3] * 9, curve[4] * 9, curve[5] * 9))}
    position={[4, -7, 0]}
    fill={null}
    stroke={within(curve) ? gold : silver}
    strokeWidth={within(curve) ? 0.16 : 0.05}
    strokeCap="round"
  />
))}
<Shape
  path={path((pen) => pen.rect(0, 0, 14, 6.4 / $bands))}
  position={[0, -7 - top, 0]}
  fill={gold}
  fillOpacity={0.14}
/>`,
      covers: '',
    },
    {
      slug: 'positions',
      title: 'Positions',
      summary: 'Use `paragraphPosition` to keep a shader pattern aligned with the text as it moves.',
      use: 'Gradients that travel with a title, or light that a title passes under.',
      note: 'paragraphPosition starts at the paragraph’s own corner. position has moved with the text.',
      params: [pick('from', 'position', 'position', 'paragraphPosition'), n('stripes', 0.5, 0.1, 2)],
      show: /const place|colorNode/gu,
      code: `const striped = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  const place = context.$from.x.mul($stripes);
  material.colorNode = mix(
    color(gold),
    color(white),
    step(0.5, fract(place)),
  );
  return material;
});

<Text
  font={black}
  material={striped}
  position={[1.6 + Math.sin(time * 1.2) * 1.6, -1.4, 0]}
  style={{ fontSize: 3.6 }}
>
  Under
</Text>`,
      covers: '',
    },
    {
      slug: 'relief',
      title: 'Relief',
      summary: 'Use the MSDF edge distance to shade a bevel inside each glyph.',
      use: 'Embossed titles, buttons, coins.',
      note: 'Only MSDF knows how far a pixel is from the edge. Give other formats their default.',
      params: [n('depth', 0.18, 0.02, 0.4, 0.01), n('turn', 1, 0, 6.28)],
      show: /dFdx|const light\b|colorNode/gu,
      code: `const relief = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  if (context.kind !== 'glyph') return material;
  if (context.format !== 'pmndrs.msdf') return material;
  const { trueDistance, pixelRange, color: ink } = context.shader;
  const inside = trueDistance.mul(pixelRange);
  const slope = smoothstep($depth, 0, trueDistance).mul(-1.6);
  const facing = normalize(
    vec3(dFdx(inside).mul(slope), dFdy(inside).mul(slope), 1),
  );
  const light = vec3(Math.cos($turn), Math.sin($turn), 0.8);
  material.colorNode = ink.mul(facing.dot(light).mul(0.8).add(0.15));
  return material;
});

<Text
  font={code}
  material={relief}
  position={[0, -1.4, 0]}
  style={{ fontSize: 5, color: gold }}
>
  COIN
</Text>`,
      covers: '',
    },
    {
      slug: 'marble',
      title: 'Marble',
      summary: 'Generate veins in a text material with procedural noise and paragraph coordinates.',
      use: 'Wood, stone, smoke: anything noise can draw.',
      note: 'Noise is worked out for every pixel. Keep it for a title, not a page.',
      params: [n('veins', 0.9, 0.2, 3), n('swirl', 5, 0, 12, 0.1)],
      show: /mx_noise_float|const (?:vein|swirl)|colorNode/gu,
      code: `const marble = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  const place = context.paragraphPosition.mul($veins);
  const swirl = mx_noise_float(place)
    .add(mx_noise_float(place.mul(2.7)).mul(0.5))
    .mul($swirl);
  const vein = sin(place.x.add(place.y).mul(1.4).add(swirl)).abs();
  material.colorNode = mix(
    color('#3b3a3f'),
    color('#f1ece4'),
    smoothstep(0, 0.45, vein),
  );
  return material;
});

<Text
  font={black}
  material={marble}
  position={[0, -0.6, 0]}
  style={{ fontSize: 5, lineHeight: 0.9 }}
>
  {'Cut\\nstone'}
</Text>`,
      covers: '',
    },
    {
      slug: 'bloom',
      title: 'Bloom',
      summary: 'Increase the text material’s brightness to feed bloom in the renderer’s post-processing pass.',
      use: 'Signs, screens, the one word that should glow.',
      note: 'Bloom belongs to the whole picture. Keep its threshold at 1 and only what you heat will glow.',
      params: [n('heat', 4, 0, 20, 0.5)],
      show: /colorNode|bloom\(/gu,
      code: `const hot = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  material.colorNode = context.shader.color.mul($heat);
  return material;
});
const sign = three.createText({
  font: black,
  text: 'OPEN',
  material: hot,
  style: { fontSize: 4, color: pink },
});
scene.add(sign);

const drawn = pass(scene, camera);
const pipeline = new RenderPipeline(renderer);
pipeline.outputNode = drawn.add(bloom(drawn, 0.6, 0.6, 1));
renderer.setAnimationLoop(() => pipeline.render());`,
      demo: `const hot = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  material.colorNode = context.shader.color.mul($heat);
  return material;
});
<Text font={black} position={[0, -0.8, 0]} style={{ fontSize: 2.4, color: silver }}>We are</Text>
<Text font={black} material={hot} position={[0, -3.4, 0]} style={{ fontSize: 4, color: pink }}>OPEN</Text>`,
      covers: '',
    },
  ],
};
