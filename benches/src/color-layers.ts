/** What stacked single-color layers cost inside text, drawn from their outlines and from a tile. */
import { glyph } from '@pmndrs/glyph';
import { colorGlyphRecord, type ColorCommand, type ColorGlyphDescription } from '@pmndrs/glyph/color';
import { path } from '@pmndrs/glyph/shape';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { color, colorGlyphsReady, registerColorFontReader } from '@pmndrs/glyph/three/color';
import * as THREE from 'three/webgpu';

import { colorFont } from './color-font.ts';
import { GLYPHS, OUTLINES } from './color-fixtures.ts';
import { Stage } from './color-stage.ts';
import { createFontDeliveryMetrics, loadSourceFont, measuredRuntimeFontBake } from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const SAMPLES = Number(search.get('samples') ?? 7);
const SIZES = (search.get('sizes') ?? '16,64').split(',').map(Number);
const COUNT = Number(search.get('counts') ?? 2000);
const LAYERS = [1, 2, 3, 4, 6, 8];
const WIDTH = 1600;

/** Translucent, so that no layer hides those under it from the shader. */
const solids = GLYPHS.flat.commands.flatMap((command, index): ColorCommand[] =>
  command.do === 'fill'
    ? [{ ...command, paint: { kind: 'solid', color: [(index % 3) / 2, (index % 4) / 3, (index % 5) / 4, 0.8] } }]
    : [],
);
const plain = LAYERS.map((layers): ColorGlyphDescription => ({ ...GLYPHS.flat, commands: solids.slice(0, layers) }));
/** Too small to see, but a glyph with a gradient has a tile. */
const speck: ColorCommand = {
  do: 'fill',
  outline: 0,
  transform: [0.001, 0, 0, 0.001, 500, 300],
  paint: {
    kind: 'linear',
    geometry: [0, 0, 1, 0, 0, 1],
    stops: [
      { offset: 0, color: [0, 0, 0, 1] },
      { offset: 1, color: [1, 1, 1, 1] },
    ],
  },
};
const glyphs = [...plain, ...plain.map((flat) => ({ ...flat, commands: [...flat.commands, speck] }))];

try {
  await glyph.init();
  const stage = new Stage(search.get('backend') === 'webgl');
  await stage.init();
  registerColorFontReader(() => ({
    glyph: (id) => (glyphs[id - 1] === undefined ? undefined : colorGlyphRecord(glyphs[id - 1]!)),
    outline: (key) => path(OUTLINES[key]!).segments,
  }));
  const font = await loadSourceFont({
    source: URL.createObjectURL(new Blob([colorFont(glyphs, OUTLINES)])),
    raster: color,
    runtimeBake: measuredRuntimeFontBake(createFontDeliveryMetrics('runtime')),
  });
  const root = glyph.handle('color-layers', defineThreeConfig({}))('color-layers');
  const report: Record<string, unknown> = {};
  const target = new THREE.RenderTarget(WIDTH, WIDTH, { depthBuffer: false });
  for (const size of SIZES) {
    const columns = Math.floor(WIDTH / size);
    const count = Math.min(COUNT, columns * columns);
    stage.look(WIDTH, WIDTH);
    for (const [index, layers] of LAYERS.entries()) {
      const cells: Record<string, unknown> = { count };
      for (const [name, at] of [
        ['outlines', index],
        ['tile', index + LAYERS.length],
      ] as const) {
        const text = root.createText({
          font,
          text: Array.from({ length: Math.ceil(count / columns) }, () =>
            String.fromCodePoint(0xe000 + at).repeat(columns),
          ).join('\n'),
          style: { fontSize: size, lineHeight: 1, color: '#336699' },
        });
        stage.scene.add(text);
        await stage.time(target, 1);
        await colorGlyphsReady(stage.renderer);
        cells[name] = (await stage.time(target, SAMPLES)).done;
        text.removeFromParent();
        text.dispose();
      }
      report[`${size} px, ${layers} layers`] = cells;
    }
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
