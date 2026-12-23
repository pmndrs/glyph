/** The Three renderer of the shape proof, drawing with the TSL or the TypeGPU shader. */
import { path } from '@pmndrs/glyph/shape';
import type * as TslShapes from '@pmndrs/glyph/three/shape';
import type * as TypeGpuShapes from '@pmndrs/glyph/three/typegpu/shape';
import * as THREE from 'three/webgpu';

import type { ShapeProofRenderer } from './shape-proof-contract.ts';
import { difference, pixelsOf, SIZE } from './shape-proof-pixels.ts';

const WAVE = 'M16 96C48 -20 80 210 112 96S160 20 176 120';

export async function createThreeRenderer(
  shapes: typeof TslShapes | typeof TypeGpuShapes,
  backend: 'webgpu' | 'webgl',
): Promise<ShapeProofRenderer> {
  // The two entries' classes share their base and add nothing to it, so either pair of types describes both.
  const { defineShapeMaterial, Shape, ShapeGroup, Svg } = shapes as typeof TslShapes;
  type Shape = TslShapes.Shape;
  type ShapeGroup = TslShapes.ShapeGroup;
  const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: backend === 'webgl' });
  renderer.setPixelRatio(1);
  renderer.setSize(SIZE, SIZE);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  document.body.append(renderer.domElement);
  await renderer.init();
  const errors: string[] = [];
  if (backend === 'webgpu') {
    const { device } = renderer.backend as unknown as { device: GPUDevice };
    device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  }
  return {
    errors,
    async draw(properties, { size, scale, origin, tilt }) {
      const shape = new Shape(properties);
      if (tilt === undefined) shape.position.set(origin, -origin, 0);
      else shape.rotation.set(...tilt.rotation);
      shape.scale.y = tilt?.stretch ?? 1;
      renderer.setSize(size, size);
      const pixels = capture(shape, tilt === undefined ? camera(size / scale) : perspective(), size);
      renderer.setSize(SIZE, SIZE);
      shape.dispose();
      return pixels;
    },
    async drawSvg(source) {
      const drawing = new Svg(source);
      const pixels = capture(drawing);
      drawing.dispose();
      return pixels;
    },
    blendsLinearly: true,
    async paint(source, next) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      const drawing = typeof source === 'string' ? new Svg(source) : new Shape(source);
      let pixels = capture(drawing);
      if (next !== undefined) pixels = capture((drawing as Shape).set(next));
      drawing.dispose();
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      return pixels;
    },
    behaviours,
  };

  function camera(extent = SIZE): THREE.OrthographicCamera {
    const result = new THREE.OrthographicCamera(0, extent, 0, -extent, -500, 500);
    result.updateMatrixWorld();
    return result;
  }

  function perspective(): THREE.PerspectiveCamera {
    const result = new THREE.PerspectiveCamera(50, 1, 1, 1000);
    result.position.z = 200;
    result.updateMatrixWorld();
    return result;
  }

  function capture(object: THREE.Object3D, view: THREE.Camera = camera(), size = SIZE): Uint8ClampedArray {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0);
    scene.add(object);
    renderer.render(scene, view);
    const pixels = pixelsOf((context) => context.drawImage(renderer.domElement, 0, 0), 1, size);
    scene.remove(object);
    return pixels;
  }

  /** Properties of batching, culling and state that a picture of one shape cannot show. */
  async function behaviours(): Promise<Record<string, boolean>> {
    const results: Record<string, boolean> = {};
    const same = (left: Uint8ClampedArray, right: Uint8ClampedArray) =>
      left.every((value, index) => value === right[index]);
    const square = path('M0 0H20V20H0Z');
    const make = (parent: THREE.Object3D, group: ShapeGroup | undefined) => {
      for (let index = 0; index < 600; index += 1) {
        const shape = new Shape({
          path: index % 3 === 0 ? path('M0 0L20 10L0 20') : square,
          fill: index % 3 === 0 ? null : new THREE.Color().setHSL(index / 600, 1, 0.5),
          stroke: index % 3 === 0 ? 0xffffff : null,
          strokeWidth: 3,
          opacity: 0.6,
        });
        shape.position.set((index * 37) % SIZE, -((index * 53) % SIZE), 0);
        shape.rotation.z = index;
        shape.renderOrder = group === undefined ? index : 0;
        parent.add(shape);
      }
    };
    const group = new ShapeGroup();
    make(group, group);
    const loose = new THREE.Group();
    make(loose, undefined);
    const grouped = capture(group);
    // The two transform a vertex by different products of the same matrices, which may round apart by a level or two.
    const apart = difference('600 grouped shapes', grouped, capture(loose)).worst;
    if (apart > 0) console.info('grouped and single draws differ by', apart);
    results['600 grouped shapes match 600 single draws'] = apart <= 2;
    results['600 shapes take 3 draws'] = group.draws === 3;

    const moved = group.children.find((child) => child instanceof Shape) as Shape;
    moved.set({ fill: null, stroke: 0xff0000 });
    moved.position.set(100, -100, 0);
    const changed = capture(group);
    results['a change shows in the next frame'] = !same(grouped, changed);
    moved.visible = false;
    const hidden = capture(group);
    moved.removeFromParent();
    const removed = difference('hiding against removing', hidden, capture(group)).worst;
    if (removed > 0) console.info('hiding and removing differ by', removed);
    results['hiding equals removing'] = removed <= 2;

    // Off to one side: the draws whose bounds the camera cannot see are not submitted, and none that it sees is missed.
    const wide = new ShapeGroup();
    for (let index = 0; index < 1024; index += 1) {
      const shape = new Shape({ path: square });
      shape.position.set(index * 30, -80, 0);
      wide.add(shape);
    }
    renderer.info.reset();
    const near = capture(wide);
    const drawn = renderer.info.render.drawCalls;
    results['one of four draws is submitted'] = drawn === 1;
    for (const child of wide.children) child.frustumCulled = false;
    (wide.children[1] as Shape).set({ opacity: 1 });
    results['culled and unculled pictures match'] = same(near, capture(wide));

    // Outlines replaced over and over must not grow the atlas without bound, nor disturb a shape that stays.
    const still = new Shape({ path: path(WAVE), fill: null, stroke: 0xffffff, strokeWidth: 4 });
    const original = capture(still);
    const churn = new Shape({ path: square });
    for (let index = 0; index < 3000; index += 1) churn.set({ path: path((pen) => pen.ellipse(0, 0, 5 + index)) });
    capture(churn);
    results['a shape survives 3000 replaced outlines'] = same(original, capture(still));

    const tinted = defineShapeMaterial(({ shader, createDefaultMaterial }) => {
      const material = createDefaultMaterial() as THREE.MeshBasicNodeMaterial;
      material.colorNode = shader.data.rgb;
      return material;
    });
    const swatch = new Shape({ path: square, material: tinted, data: [0, 1, 0, 0] });
    swatch.scale.setScalar(9);
    const green = capture(swatch);
    const middle = (90 * SIZE + 90) * 4;
    results['a material reads its shape data'] = green[middle] === 0 && green[middle + 1] === 255;

    const lit = defineShapeMaterial(({ shader }) => {
      const material = new THREE.MeshLambertNodeMaterial({ transparent: true, side: THREE.DoubleSide });
      material.positionNode = shader.position;
      material.normalNode = shader.normalView;
      material.colorNode = shader.color;
      material.opacityNode = shader.opacity;
      return material;
    });
    const lamp = new THREE.Group();
    const facing = new Shape({ path: square, material: lit });
    facing.scale.setScalar(9);
    const sun = new THREE.DirectionalLight(0xffffff, Math.PI * 0.5);
    sun.position.set(0, 0, 100);
    lamp.add(facing, sun);
    const shade = capture(lamp)[middle]!;
    results['a lit shape faces its light'] = Math.abs(shade - 128) <= 2;
    facing.scale.x = -9;
    facing.position.x = 180;
    const mirrored = capture(lamp)[middle]!;
    facing.scale.x = 9;
    facing.position.x = 0;
    facing.rotation.y = Math.PI;
    facing.position.x = 180;
    const behind = capture(lamp)[middle]!;
    results['a mirrored and a turned shape are lit as a plane is'] = mirrored === shade && behind === shade;

    // 256 red shapes under a green one, which is in the next draw: depth sorting must keep them in order.
    const stacked = new ShapeGroup();
    for (let index = 0; index <= 256; index += 1) {
      const shape = new Shape({ path: square, fill: index === 256 ? 0x00ff00 : 0xff0000 });
      shape.scale.setScalar(6);
      shape.position.set(index === 256 ? -60 : (index % 16) * 8 - 60, index === 256 ? 60 : 60 - (index >> 4) * 8, 0);
      stacked.add(shape);
    }
    results['a tilted group keeps its order from draw to draw'] = [-0.6, 0.6].every((tilt) => {
      stacked.rotation.x = tilt;
      const pixels = capture(stacked, perspective());
      const center = (SIZE / 2) * (SIZE + 1) * 4;
      return pixels[center] === 0 && pixels[center + 1] === 255;
    });

    const target = new THREE.RenderTarget(SIZE / 2, SIZE / 2);
    const rule = new Shape({
      path: path('M0 90H180'),
      fill: null,
      stroke: 0xffffff,
      strokeWidth: 10,
      strokeUnits: 'pixel',
    });
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0);
    scene.add(rule);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera());
    const column = await renderer.readRenderTargetPixelsAsync(target, SIZE / 4, 0, 1, SIZE / 2);
    renderer.setRenderTarget(null);
    target.dispose();
    // WebGPU pads each row of what it reads to 256 bytes.
    const row = column.length >= (SIZE / 2 - 1) * 256 ? 256 : 4;
    let ink = 0;
    for (let y = 0; y < SIZE / 2; y += 1) ink += column[y * row]! / 255;
    if (Math.abs(ink - 10) > 0.1) console.info('a line 10 pixels wide in a render target has ink', ink);
    results['a line of pixels is as wide in a render target'] = Math.abs(ink - 10) <= 0.1;

    await shadows(results);
    return results;
  }

  async function shadows(results: Record<string, boolean>): Promise<void> {
    const scene = new THREE.Scene();
    renderer.shadowMap.enabled = true;
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(800, 800),
      new THREE.MeshLambertNodeMaterial({ color: 0xffffff }),
    );
    wall.position.z = -30;
    wall.receiveShadow = true;
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.z = 200;
    light.castShadow = true;
    Object.assign(light.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 1, far: 400 });
    light.shadow.mapSize.set(1024, 1024);
    // Seen from the side, the ring's shadow lies wholly beside the ring.
    const ring = new Shape({ path: path('M0 -30A30 30 0 1 1 -.1 -30ZM0 -15A15 15 0 1 0 .1 -15Z'), fill: 0x000000 });
    ring.position.z = 50;
    scene.add(wall, light, light.target, ring);
    const view = new THREE.OrthographicCamera(-SIZE / 2, SIZE / 2, SIZE / 2, -SIZE / 2, -500, 500);
    view.position.set(100, 0, 100);
    view.lookAt(0, 0, 10);
    const dark = async (): Promise<number> => {
      // Three draws a shadow map once in an animation frame.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      renderer.render(scene, view);
      const pixels = pixelsOf((context) => context.drawImage(renderer.domElement, 0, 0));
      return pixels.reduce((sum, value, index) => (index % 4 === 0 && value < 100 ? sum + 1 : sum), 0);
    };
    const ink = await dark();
    ring.castShadow = true;
    const both = await dark();
    ring.set({ opacity: 0.4 });
    const faint = await dark();
    const area = Math.PI * (30 ** 2 - 15 ** 2) * Math.cos(Math.atan2(100, 90));
    results['a ring casts the shadow of a ring'] = Math.abs(ink / area - 1) < 0.05 && Math.abs(both / area - 2) < 0.08;
    results['faint ink casts none'] = faint < area * 0.05;
    if (Object.values(results).includes(false)) console.warn('shadow', { ink, both, faint, area });
    renderer.shadowMap.enabled = false;
  }
}
