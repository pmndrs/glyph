/** The PixiJS 3D renderer of the shape proof: one view, unlit and in display space, so stored values are coverage. */
import { Pixi3DShape, Pixi3DSvg } from '@pmndrs/glyph/pixi3d/shape';
import { path } from '@pmndrs/glyph/shape';
import { Container3D, DirectionalLight, Material3D, View3D } from '@pixi/3d';
import { Application } from 'pixi.js';
import { Euler, Quaternion } from 'three/webgpu';

import type { ShapeProofProperties, ShapeProofRenderer, ShapeProofView } from './shape-proof-contract.ts';
import { difference, pixelsOf, SIZE } from './shape-proof-pixels.ts';

export async function createPixi3DRenderer(backend: 'webgpu' | 'webgl'): Promise<ShapeProofRenderer> {
  const errors: string[] = [];
  const app = new Application();
  await app.init({
    width: SIZE,
    height: SIZE,
    preference: backend,
    antialias: false,
    resolution: 1,
    autoStart: false,
    background: 0x000000,
    preserveDrawingBuffer: true,
  });
  if (app.renderer.name !== backend) throw new Error(`PixiJS chose ${app.renderer.name}, not ${backend}`);
  document.body.append(app.canvas);
  if ('gpu' in app.renderer) {
    app.renderer.gpu.device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  }
  // PixiJS reports a shader that does not compile, and a WebGL error, to the console alone.
  const report = console.error;
  console.error = (...values: unknown[]) => {
    errors.push(values.map(String).join(' '));
    report(...values);
  };
  const view = new View3D({ width: SIZE, height: SIZE, background: 0x000000, toneMapping: 'none' });
  app.stage.addChild(view);

  return {
    errors,
    draw,
    async drawSvg(source) {
      const drawing = new Pixi3DSvg(source);
      facing();
      const pixels = capture(drawing);
      drawing.destroy();
      return pixels;
    },
    blendsLinearly: false,
    async paint(source, next) {
      const drawing = typeof source === 'string' ? new Pixi3DSvg(source) : new Pixi3DShape(source);
      facing();
      let pixels = capture(drawing);
      if (next !== undefined) {
        (drawing as Pixi3DShape).update(next);
        pixels = capture(drawing);
      }
      drawing.destroy();
      return pixels;
    },
    behaviours,
  };

  async function draw(
    properties: ShapeProofProperties,
    { size, scale, origin, tilt }: ShapeProofView,
  ): Promise<Uint8ClampedArray> {
    const shape = new Pixi3DShape(properties);
    app.renderer.resize(size, size);
    view.setSize(size, size);
    if (tilt === undefined) {
      shape.position.set(origin, -origin, 0);
      facing(size / scale);
    } else {
      const { x, y, z, w } = new Quaternion().setFromEuler(new Euler(...tilt.rotation));
      shape.quaternion.set(x, y, z, w);
      shape.scale.set(1, tilt.stretch, 1);
      view.camera.usePerspective(50, 1, 1000);
      view.camera.position.set(0, 0, 200);
    }
    const pixels = capture(shape, size);
    app.renderer.resize(SIZE, SIZE);
    view.setSize(SIZE, SIZE);
    shape.destroy();
    return pixels;
  }

  /** Shows a square of `extent` units whose top left corner is the origin. */
  function facing(extent = SIZE): void {
    view.camera.useOrthographic(extent / 2, 0.1, 1000);
    view.camera.position.set(extent / 2, -extent / 2, 500);
    view.camera.quaternion.set(0, 0, 0, 1);
  }

  function capture(object: Container3D, size = SIZE): Uint8ClampedArray {
    view.root.addChild(object);
    app.render();
    const pixels = pixelsOf((context) => context.drawImage(app.canvas, 0, 0), 1, size);
    view.root.removeChild(object);
    return pixels;
  }

  async function behaviours(): Promise<Record<string, boolean>> {
    const results: Record<string, boolean> = {};
    facing();
    const same = (left: Uint8ClampedArray, right: Uint8ClampedArray) =>
      left.every((value, index) => value === right[index]);
    const square = path('M0 0H20V20H0Z');
    const chevron = path('M0 0L20 10L0 20');
    const scatter = (count: number) => {
      const group = new Container3D();
      for (let index = 0; index < count; index += 1) {
        const shape = new Pixi3DShape({
          path: square,
          fill: [index / count, 1 - index / count, 0.5],
          stroke: '#fff',
          strokeWidth: index % 4,
          opacity: 0.6,
        });
        shape.position.set((index * 37) % SIZE, -((index * 53) % SIZE), index / count);
        shape.rotation.z = index;
        group.addChild(shape);
      }
      return group;
    };
    const one = scatter(1);
    const drawsOfOne = countDraws(backend, () => capture(one));
    const many = scatter(600);
    let all = capture(one);
    const drawsOfMany = countDraws(backend, () => (all = capture(many)));
    results['600 shapes of a path take the draws of one'] = drawsOfOne > 0 && drawsOfMany === drawsOfOne;
    one.destroy({ children: true });

    const moved = many.children[300] as Pixi3DShape;
    moved.update({ path: chevron, fill: null, stroke: '#ff0000', strokeWidth: 3 });
    moved.position.set(100, -100, 2);
    results['a change shows in the next frame'] = !same(all, capture(many));
    moved.visible = false;
    const hidden = capture(many);
    moved.destroy();
    results['hiding equals removing'] = difference('hiding against removing', hidden, capture(many)).worst === 0;
    many.destroy({ children: true });

    // Outlines replaced over and over must not grow the atlas without bound, nor disturb a shape that stays.
    const still = new Pixi3DShape({ path: path('M16 96C48 -20 80 210 112 96S160 20 176 120Z'), stroke: '#888' });
    const stay = new Pixi3DSvg(LAYERS);
    const originals = [capture(still), capture(stay)] as const;
    const churn = new Pixi3DShape({ path: square });
    for (let index = 0; index < 3000; index += 1) churn.update({ path: path((pen) => pen.ellipse(0, 0, 5 + index)) });
    capture(churn);
    results['shapes survive 3000 replaced outlines'] =
      same(originals[0], capture(still)) && same(originals[1], capture(stay));
    churn.destroy();
    still.destroy();

    // Paint order holds within a drawing whatever leaves the view, and from behind, where the picture is mirrored.
    const passing = new Pixi3DShape({ path: square });
    view.root.addChild(passing, stay);
    app.render();
    passing.destroy();
    results["a drawing keeps the document's order"] = same(originals[1], capture(stay));
    stay.rotation.y = Math.PI;
    stay.position.x = SIZE;
    const behind = capture(stay);
    results['and keeps it seen from behind'] = same(originals[1], mirrored(behind));
    stay.rotation.y = 0;
    stay.position.x = 0;
    stay.shapes[2]!.update({ fill: '#ffffff' });
    const recolored = capture(stay);
    results['one shape of a drawing changes alone'] =
      at(recolored, 96, 96)[1] === 255 && at(recolored, 40, 40)[1] === 128;
    stay.shapes[2]!.update({ path: chevron });
    results['and takes another path'] = at(capture(stay), 96, 96)[1] === 128;
    stay.shapes[1]!.update({ visible: false });
    results['and hides'] = at(capture(stay), 96, 96)[1] === 0;
    stay.destroy();

    const named = new Pixi3DShape({ path: path('M0 0H192V192H0Z'), fill: 'rebeccapurple' });
    results['a color shows as authored'] = String(at(capture(named), 96, 96)) === '102,51,153';
    named.destroy();

    const lamp = new Container3D();
    const facingLamp = new Pixi3DShape({
      path: path('M0 0H192V192H0Z'),
      material: (options) => new Material3D({ ...options, roughness: 1, metallic: 0 }),
    });
    lamp.addChild(facingLamp);
    const unlit = at(capture(lamp), 96, 96)[0]!;
    lamp.addChild(new DirectionalLight({ intensity: 2 }));
    results['a lit shape faces its light'] = unlit < 60 && at(capture(lamp), 96, 96)[0]! > unlit + 80;
    lamp.destroy({ children: true });

    // Every Application's shapes share the textures of one atlas, which must outlive the first of them.
    const disc = { path: path((pen) => pen.ellipse(96, 96, 80)), stroke: '#ffffff', strokeWidth: 5 } as const;
    const flat = { size: SIZE, scale: 1, origin: 0 };
    const before = await draw(disc, flat);
    app.destroy(true, { children: true });
    const next = await createPixi3DRenderer(backend);
    results['a second application draws the same'] = same(before, await next.draw(disc, flat));
    return results;
  }
}

/** Three squares, each inside the one before it. */
const LAYERS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">
<path d="M0 0H192V192H0Z" fill="#ff0000"/><path d="M20 20H172V172H20Z" fill="#008000"/>
<path d="M60 60H132V132H60Z" fill="#0000ff" stroke="#fff" stroke-width="4"/></svg>`;

function at(pixels: Uint8ClampedArray, x: number, y: number): number[] {
  return [...pixels.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3)];
}

function mirrored(pixels: Uint8ClampedArray): Uint8ClampedArray {
  const result = new Uint8ClampedArray(pixels.length);
  for (let index = 0; index < pixels.length; index += 4) {
    const pixel = index / 4;
    const other = pixel - (pixel % SIZE) + (SIZE - 1 - (pixel % SIZE));
    result.set(pixels.subarray(index, index + 4), other * 4);
  }
  return result;
}

/** Draw commands the GPU API is given while `run` renders. */
function countDraws(backend: 'webgpu' | 'webgl', run: () => void): number {
  const owners =
    backend === 'webgpu'
      ? [GPURenderPassEncoder.prototype, GPURenderBundleEncoder.prototype]
      : [WebGL2RenderingContext.prototype];
  let draws = 0;
  const restore: (() => void)[] = [];
  for (const owner of owners as unknown as Record<string, (...values: unknown[]) => unknown>[]) {
    for (const name of Object.getOwnPropertyNames(owner).filter((key) => /^draw(?!Buffers|ingBuffer)/u.test(key))) {
      const original = owner[name]!;
      owner[name] = function (this: unknown, ...values) {
        draws += 1;
        return original.apply(this, values);
      };
      restore.push(() => void (owner[name] = original));
    }
  }
  try {
    run();
  } finally {
    for (const undo of restore) undo();
  }
  return draws;
}
