/**
 * Lines of code in a font that colors syntax itself, one flat outline a glyph, given with `--font`: the browser's
 * picture beside Glyph's, and what such glyphs cost beside the same font drawn in one color by Slug.
 */
import { glyph, slug } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { color, colorGlyphsReady, registerColorFontReader } from '@pmndrs/glyph/three/color';
import * as THREE from 'three/webgpu';

import { difference } from './color-compare.ts';
import { readFlatColorFont } from './color-font-reader.ts';
import { Stage } from './color-stage.ts';
import { createFontDeliveryMetrics, loadSourceFont, measuredRuntimeFontBake } from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const SAMPLES = Number(search.get('samples') ?? 9);
const COUNTS = (search.get('counts') ?? '2000,8000').split(',').map(Number);
const SIZE = 32;
const [WIDTH, HEIGHT] = [960, 960];
const LINES = `// Colored by the font itself
const answer = 42; let name = "glyph";
function add(a, b) { return a + b; }
if (answer !== 0x2a) throw new Error('no');
export class Shape extends Base { #x = null }
<div className="box">{items.map(f)}</div>
/* comment */ while (true) { break; } // end`.split('\n');

try {
  await glyph.init();
  const stage = new Stage(search.get('backend') === 'webgl');
  await stage.init();
  const file = await (await fetch('/local-font')).arrayBuffer();
  const face = new FontFace('Code', file);
  await face.load();
  document.fonts.add(face);
  const version = search.get('only') === 'v0' ? 0 : 1;
  registerColorFontReader(({ source, palette }) => readFlatColorFont(source, palette, version));
  const report: Record<string, unknown> = {};
  const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
  const url = URL.createObjectURL(new Blob([file]));
  const timed = async <Result>(name: string, load: () => Promise<Result>) => {
    const start = performance.now();
    const result = await load();
    report[name] = { ms: performance.now() - start };
    return result;
  };
  const colored = await timed('load color', () => loadSourceFont({ source: url, raster: color, runtimeBake }));
  const plain = await timed('load slug', () => loadSourceFont({ source: url, raster: slug, runtimeBake }));
  const root = glyph.handle('color-code', defineThreeConfig({}))('color-code');
  const add = (font: typeof colored | typeof plain, text: string, fontSize: number) => {
    const made = root.createText({
      font: font as typeof colored,
      text,
      style: { fontSize, lineHeight: 1.25, color: '#d0d0d0' },
    });
    stage.scene.add(made);
    return made;
  };
  const remove = (text: ReturnType<typeof add>) => {
    text.removeFromParent();
    text.dispose();
  };

  const first = performance.now();
  const text = add(colored, LINES.join('\n'), SIZE);
  const split: Record<string, number> = { create: performance.now() - first };
  const step = async (name: string, run: () => unknown) => {
    const start = performance.now();
    await run();
    split[name] = performance.now() - start;
  };
  await step('publish', () => stage.scene.updateMatrixWorld(true));
  const onto = new THREE.RenderTarget(WIDTH, HEIGHT, { depthBuffer: false });
  stage.look(WIDTH, HEIGHT);
  stage.renderer.setRenderTarget(onto);
  await step('render', () => stage.renderer.render(stage.scene, stage.camera));
  await step('gpu', () => stage.settle());
  await step('shaders', () => colorGlyphsReady(stage.renderer));
  await step('render shown', () => stage.renderer.render(stage.scene, stage.camera));
  await step('gpu shown', () => stage.settle());
  stage.renderer.setRenderTarget(null);
  onto.dispose();
  report['first frame'] = split;
  await colorGlyphsReady(stage.renderer);
  const ours = await stage.pixels(WIDTH, HEIGHT);
  remove(text);
  const reference = new OffscreenCanvas(WIDTH, HEIGHT);
  const context = reference.getContext('2d')!;
  context.font = `${SIZE}px Code`;
  context.fillStyle = '#d0d0d0';
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = context.measureText('x');
  const line = SIZE * 1.25;
  for (const [index, words] of LINES.entries()) {
    context.fillText(words, 0, index * line + (line - ascent - descent) / 2 + ascent);
  }
  const { data } = context.getImageData(0, 0, WIDTH, HEIGHT);
  const theirs = Uint8Array.from(data, (value, index) =>
    index % 4 === 3 ? value : Math.round((value * data[index - (index % 4) + 3]!) / 255),
  );
  const apart = difference(ours, theirs, WIDTH);
  report.picture = apart;
  const show = document.createElement('canvas');
  show.id = 'pictures';
  [show.width, show.height] = [WIDTH, line * LINES.length * 2 + 20];
  document.body.append(show);
  const picture = show.getContext('2d')!;
  picture.fillStyle = '#101418';
  picture.fillRect(0, 0, show.width, show.height);
  const straight = new ImageData(WIDTH, HEIGHT);
  for (let at = 0; at < ours.length; at += 1) {
    straight.data[at] = at % 4 === 3 ? ours[at]! : (ours[at]! * 255) / Math.max(ours[at - (at % 4) + 3]!, 1);
  }
  const own = new OffscreenCanvas(WIDTH, HEIGHT);
  own.getContext('2d')!.putImageData(straight, 0, 0);
  picture.drawImage(own, 0, 0);
  picture.drawImage(reference, 0, line * LINES.length + 20);

  if (search.get('only') !== 'pictures') {
    const target = new THREE.RenderTarget(WIDTH, HEIGHT, { depthBuffer: false });
    const code = LINES.join('  ');
    for (const count of COUNTS) {
      const columns = Math.ceil(Math.sqrt(count * 2));
      const size = WIDTH / columns / 0.6;
      const page = (shift: number) =>
        Array.from({ length: Math.ceil(count / columns) }, (_, row) =>
          code
            .repeat(4)
            .slice((row * 7 + shift) % code.length)
            .padEnd(columns)
            .slice(0, columns),
        ).join('\n');
      const pages = [page(0), page(1)];
      stage.look(WIDTH, HEIGHT);
      const cells: Record<string, unknown> = { fontSize: size };
      for (const round of [0, 1]) {
        for (const [name, font] of [
          ['slug', plain],
          ['color', colored],
        ] as const) {
          const body = add(font, pages[0]!, size);
          await stage.time(target, 1);
          await colorGlyphsReady(stage.renderer);
          cells[`${name} ${round}`] = {
            still: await stage.time(target, SAMPLES),
            all: await stage.time(target, SAMPLES, (pass) => body.set({ text: pages[pass & 1]! })),
          };
          remove(body);
        }
      }
      report[`${count} glyphs`] = cells;
    }
  }
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
