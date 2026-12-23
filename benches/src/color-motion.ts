/**
 * Tiles under use: more glyphs than they hold, a zoom from tile to outlines, text turned away from the camera, and a
 * renderer whose device is lost.
 */
import { glyph } from '@pmndrs/glyph';
import { colorGlyphRecord, type ColorCommand, type ColorGlyphDescription } from '@pmndrs/glyph/color';
import { path } from '@pmndrs/glyph/shape';
import { color, colorGlyphsReady, registerColorFontReader } from '@pmndrs/glyph/three/color';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

import { ColorTiles } from '../../packages/glyph/src/three/internal/color-tiles.ts';
import { averaged } from './color-compare.ts';
import { GLYPHS, OUTLINES } from './color-fixtures.ts';
import { colorFont, drawWithFont } from './color-font.ts';
import { median, Stage } from './color-stage.ts';
import { createFontDeliveryMetrics, loadSourceFont, measuredRuntimeFontBake } from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const webgl = search.get('backend') === 'webgl';
const pictures = Object.values(GLYPHS);
/** More than the 256 tiles there can be. */
const COUNT = 600;
const COLUMNS = 25;

/** Each its own color, with a translucent disc over it, so that no two tiles look alike and none folds to one color. */
const tint = (index: number) => [(index % 9) * 30, (Math.floor(index / 9) % 9) * 30, 60 + Math.floor(index / 81) * 20];
const own = Array.from({ length: COUNT }, (_, index): ColorGlyphDescription => {
  const [red, green, blue] = tint(index).map((value) => value / 255) as [number, number, number];
  return {
    unitsPerEm: 1000,
    bounds: [0, -150, 1000, 850],
    clipBox: true,
    commands: [
      { do: 'fill', paint: { kind: 'solid', color: [red, green, blue, 1] } },
      { do: 'fill', outline: 5, paint: { kind: 'solid', color: [1, 1, 1, 0.5] } } satisfies ColorCommand,
    ],
  };
});
const glyphs = [...pictures, ...own];
const character = (index: number) => String.fromCodePoint(0xe000 + index);

registerColorFontReader(() => ({
  glyph: (id) => (glyphs[id - 1] === undefined ? undefined : colorGlyphRecord(glyphs[id - 1]!)),
  outline: (key) => path(OUTLINES[key]!).segments,
}));

/** The tiles last used, to know that a case reached what it is there for. */
let tiles: ColorTiles | undefined;
let gone = 0;
const use = ColorTiles.prototype.use;
ColorTiles.prototype.use = function (this: ColorTiles, ...given) {
  tiles = this;
  const [, font, rows] = given;
  use.apply(this, given);
  gone = rows.filter((row) => font.tiles[row] === undefined).length;
};

const show = document.createElement('canvas');
show.id = 'pictures';
[show.width, show.height] = [1200, 1000];
document.body.append(show);
const context = show.getContext('2d')!;
context.fillStyle = '#fff';
context.fillRect(0, 0, show.width, show.height);
function paste(pixels: Uint8Array, width: number, height: number, x: number, y: number): void {
  const picture = new ImageData(width, height);
  for (let at = 0; at < pixels.length; at += 1) {
    picture.data[at] = at % 4 === 3 ? pixels[at]! : (pixels[at]! * 255) / Math.max(pixels[at - (at % 4) + 3]!, 1);
  }
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(picture, 0, 0);
  context.drawImage(canvas, x, y);
}

const meanApart = (left: Uint8Array, right: Uint8Array) => {
  let sum = 0;
  let inked = 0;
  for (let at = 0; at < left.length; at += 1) {
    sum += Math.abs(left[at]! - right[at]!);
    if (at % 4 === 3 && (left[at] !== 0 || right[at] !== 0)) inked += 4;
  }
  return sum / Math.max(inked, 1);
};

try {
  await glyph.init();
  let stage = new Stage(webgl);
  await stage.init();
  const file = colorFont(glyphs, OUTLINES);
  const face = new FontFace('Motion', file);
  await face.load();
  document.fonts.add(face);
  const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
  const emoji = await loadSourceFont({ source: URL.createObjectURL(new Blob([file])), raster: color, runtimeBake });
  const root = glyph.handle('color-motion', defineThreeConfig({}))('color-motion');
  const make = (text: string, fontSize: number) => {
    const made = root.createText({ font: emoji, text, style: { fontSize, lineHeight: 1, color: '#336699' } });
    stage.scene.add(made);
    return made;
  };
  const report: Record<string, unknown> = {};

  // Glyphs first to last, each the color that only it has at a corner of its square.
  const SIZE = 24;
  const range = async (first: number, last: number) => {
    const shown = Array.from({ length: last - first }, (_, index) => first + index);
    const lines = Array.from({ length: Math.ceil(shown.length / COLUMNS) }, (_, line) =>
      shown.slice(line * COLUMNS, (line + 1) * COLUMNS),
    );
    const text = make(
      lines.map((line) => line.map((index) => character(pictures.length + index)).join('')).join('\n'),
      SIZE,
    );
    text.position.y = SIZE * 0.15;
    const [width, height] = [COLUMNS * SIZE, lines.length * SIZE];
    await stage.pixels(width, height);
    await colorGlyphsReady(stage.renderer);
    const pixels = await stage.pixels(width, height);
    let wrong = 0;
    for (const [place, index] of shown.entries()) {
      const at = ((Math.floor(place / COLUMNS) * SIZE + 2) * width + (place % COLUMNS) * SIZE + 2) * 4;
      if (tint(index).some((value, channel) => Math.abs(pixels[at + channel]! - value) > 2)) wrong += 1;
    }
    text.removeFromParent();
    text.dispose();
    return { pixels, width, height, cell: { wrong, texels: tiles?.target.width, withoutTile: gone } };
  };
  const steps = {
    '10 glyphs': [0, 10],
    '60 glyphs': [0, 60],
    '200 glyphs': [0, 200],
    'other 200': [200, 400],
  } as const;
  const reached: Record<string, { wrong: number; texels: number | undefined; withoutTile: number }> = {};
  for (const [name, [first, last]] of Object.entries(steps)) reached[name] = (await range(first, last)).cell;
  reached['the first 200 again'] = (await range(0, 200)).cell;
  const all = await range(0, COUNT);
  reached['600 at once'] = all.cell;
  reached['200 after them'] = (await range(300, 500)).cell;
  paste(all.pixels, all.width, all.height, 0, 0);
  report.tiles = {
    passes:
      Object.values(reached).every(({ wrong }) => wrong === 0) &&
      reached['10 glyphs']!.texels === 512 &&
      reached['60 glyphs']!.texels === 1024 &&
      reached['200 glyphs']!.texels === 2048 &&
      reached['600 at once']!.withoutTile === COUNT - 256 &&
      reached['200 after them']!.withoutTile === 0,
    ...reached,
  };

  // A slow zoom through the sizes at which outlines take over: no step of it may change the picture more than others.
  const zoomed = make(pictures.map((_, index) => character(index)).join(''), 100);
  const frames: { size: number; pixels: Uint8Array }[] = [];
  const [WIDE, HIGH] = [700, 260];
  for (let size = 80; size <= 220; size *= 1.01) {
    zoomed.scale.setScalar(size / 100);
    frames.push({ size, pixels: await stage.pixels(WIDE, HIGH) });
  }
  const changes = frames.slice(1).map(({ size, pixels }, index) => ({
    size,
    change: meanApart(pixels, frames[index]!.pixels) / size,
  }));
  const usual = median(changes.map(({ change }) => change));
  const largest = changes.reduce((most, step) => (step.change > most.change ? step : most));
  report.zoom = { passes: largest.change < usual * 2, usual, largest };
  zoomed.removeFromParent();
  zoomed.dispose();

  // Turned text against the browser's picture on a plane turned alike, drawn eight times larger and averaged.
  const FRAME = 256;
  const FINER = 8;
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 4000);
  const flat = new THREE.Scene();
  const look = async (scene: THREE.Scene, size: number) => {
    const [ortho, before] = [stage.camera, stage.scene];
    Object.assign(stage, { camera, scene });
    const pixels = await stage.pixels(size, size);
    Object.assign(stage, { camera: ortho, scene: before });
    return pixels;
  };
  let column = 0;
  for (const [index, name] of Object.keys(GLYPHS).entries()) {
    const text = make(character(index), 100);
    const texture = new THREE.CanvasTexture(drawWithFont('Motion', index, 2048));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 16;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(100, 100),
      new THREE.MeshBasicNodeMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, depthTest: false }),
    );
    // The reference puts the baseline 0.85 em below its top; the font's line puts it an em below.
    plane.position.set(50, -65, 0);
    flat.add(plane);
    for (const [turn, x, y, distance] of [
      ['facing', 0, 0, 160],
      ['60 degrees about y', 0, 60, 160],
      ['75 degrees about x', 75, 0, 160],
      ['both, close', 55, 40, 90],
      ['both, far', 55, 40, 500],
    ] as const) {
      const from = new THREE.Vector3(0, 0, distance).applyEuler(
        new THREE.Euler(THREE.MathUtils.degToRad(x), THREE.MathUtils.degToRad(y), 0),
      );
      const centre = new THREE.Vector3(50, -65, 0);
      camera.position.copy(centre).add(from);
      camera.lookAt(centre);
      camera.updateMatrixWorld();
      camera.updateProjectionMatrix();
      await look(stage.scene, FRAME);
      await colorGlyphsReady(stage.renderer);
      const ours = await look(stage.scene, FRAME);
      const truth = averaged(await look(flat, FRAME * FINER), FRAME, FINER);
      const mean = meanApart(ours, truth);
      report[`${name}, ${turn}`] = { passes: mean < 6, mean };
      if (index === 0) {
        paste(ours, FRAME, FRAME, (column % 4) * 290, 610);
        paste(truth, FRAME, FRAME, (column % 4) * 290, 760);
        column += 1;
      }
    }
    flat.remove(plane);
    texture.dispose();
    text.removeFromParent();
    text.dispose();
  }

  // The device is lost and the page makes another renderer, as Three asks it to, for the scene it has.
  const kept = make(pictures.map((_, index) => character(index)).join(''), 60);
  await stage.pixels(200, 80);
  await colorGlyphsReady(stage.renderer);
  const before = await stage.pixels(200, 80);
  const { device, gl } = stage.renderer.backend as unknown as { device?: GPUDevice; gl?: WebGL2RenderingContext };
  stage.renderer.onDeviceLost = () => {};
  if (device === undefined) gl!.getExtension('WEBGL_lose_context')!.loseContext();
  else {
    device.destroy();
    await device.lost;
  }
  const { scene } = stage;
  stage = new Stage(webgl);
  Object.assign(stage, { scene });
  await stage.init();
  const first = await stage.pixels(200, 80);
  await colorGlyphsReady(stage.renderer);
  const after = await stage.pixels(200, 80);
  report['lost device'] = {
    passes: meanApart(before, after) === 0 && before.some((value) => value !== 0),
    apart: meanApart(before, after),
    firstFrameApart: meanApart(before, first),
  };
  paste(before, 200, 80, 800, 0);
  paste(after, 200, 80, 800, 100);
  kept.dispose();
  Object.assign(window, { colorCost: report });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
