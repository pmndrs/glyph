/** What a scene of shapes submits, without a renderer: draws, their order, bounds and uploads, and their lifetime. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { GlyphInputError } from '@pmndrs/glyph';
import { path } from '@pmndrs/glyph/shape';
import { defineShapeMaterial, Shape, ShapeGroup, Svg } from '@pmndrs/glyph/three/shape';
import * as THREE from 'three/webgpu';
import { reportsOf } from '../support/reported-failures.mjs';

const square = path('M0 0H10V10H0Z');
const draws = (object) => {
  const found = [];
  object.traverse((child) => {
    if (child.name === '@pmndrs/glyph:shape-draw') found.push(child);
  });
  return found;
};
const instances = (draw) => draw.geometry.instanceCount;

function groupOf(count, properties = () => ({})) {
  const group = new ShapeGroup();
  for (let index = 0; index < count; index += 1) {
    const shape = new Shape({ path: square, ...properties(index) });
    shape.position.x = index * 20;
    group.add(shape);
  }
  group.updateMatrixWorld();
  return group;
}

test('a lone Shape draws by itself, and a group takes the draw over', () => {
  const shape = new Shape({ path: square });
  shape.updateMatrixWorld();
  assert.equal(draws(shape).length, 1);
  const group = new ShapeGroup();
  group.add(shape);
  group.updateMatrixWorld();
  assert.equal(draws(shape).length, 0);
  assert.equal(draws(group).length, 1);
  shape.removeFromParent();
  shape.updateMatrixWorld();
  assert.equal(draws(shape).length, 1);
  shape.dispose();
  group.dispose();
});

test('shapes share draws up to a limit, and a material change starts another', () => {
  const group = groupOf(600);
  assert.equal(group.draws, 3);
  assert.deepEqual(draws(group).map(instances), [256, 256, 88]);
  const special = defineShapeMaterial(({ createDefaultMaterial }) => createDefaultMaterial());
  const middle = group.children.filter((child) => child instanceof Shape)[100];
  middle.set({ material: special });
  group.updateMatrixWorld();
  assert.deepEqual(draws(group).map(instances), [100, 1, 256, 243]);
  middle.set({ material: undefined });
  group.updateMatrixWorld();
  assert.deepEqual(draws(group).map(instances), [256, 256, 88]);
  group.dispose();
});

test('draws of one material share it, so one that comes or goes compiles nothing', () => {
  const special = defineShapeMaterial(({ createDefaultMaterial }) => createDefaultMaterial());
  const group = groupOf(300);
  const [first, second] = draws(group);
  assert.equal(first.material, second.material);
  assert.notEqual(first.states, second.states);
  const middle = group.children.filter((child) => child instanceof Shape)[100];
  middle.set({ material: special });
  group.updateMatrixWorld();
  const [before, own, after] = draws(group).map((draw) => draw.material);
  assert.equal(before, first.material);
  assert.equal(after, first.material);
  assert.notEqual(own, first.material);

  const other = groupOf(1);
  other.children.find((child) => child instanceof Shape).set({ material: special });
  other.updateMatrixWorld();
  assert.equal(draws(other)[0].material, own);

  let released = 0;
  const [draw] = draws(other);
  draw.addEventListener('dispose', () => (released += 1));
  own.addEventListener('dispose', () => assert.fail('the material outlives its draws'));
  other.dispose();
  assert.equal(released, 1);
  group.dispose();
});

test('each draw bounds its own shapes, strokes included, and a hidden one bounds nothing', () => {
  const group = groupOf(512, () => ({ stroke: 'red', strokeWidth: 4, strokeJoin: 'round' }));
  const [first, second] = draws(group);
  assert.ok(first.geometry.boundingBox.max.x < second.geometry.boundingBox.min.x + 10);
  assert.ok(first.geometry.boundingBox.min.x <= -2 && first.geometry.boundingBox.max.y >= 2);
  assert.ok(first.frustumCulled);
  const shapes = group.children.filter((child) => child instanceof Shape);
  for (const shape of shapes.slice(256)) shape.visible = false;
  group.updateMatrixWorld();
  assert.ok(second.geometry.boundingBox.isEmpty());
  shapes[0].set({ strokeUnits: 'pixel' });
  group.updateMatrixWorld();
  assert.equal(first.frustumCulled, false, 'a stroke measured in pixels has no bound in the scene');
  group.dispose();
});

test('only the draw that changed is written again', () => {
  const group = groupOf(600);
  const written = draws(group);
  const versions = () => written.map((draw) => draw.geometry.getAttribute('shapeInstance').version);
  const before = versions();
  group.updateMatrixWorld();
  assert.deepEqual(versions(), before);
  const shapes = group.children.filter((child) => child instanceof Shape);
  shapes[300].set({ path: path('M0 0H5V5Z') });
  group.updateMatrixWorld();
  assert.deepEqual(
    versions().map((version, index) => version - before[index]),
    [0, 1, 0],
  );
  shapes[0].set({ fill: 'red' });
  shapes[0].position.y = 4;
  group.position.x = 100;
  group.updateMatrixWorld();
  assert.deepEqual(
    versions().map((version, index) => version - before[index]),
    [0, 1, 0],
  );
  group.dispose();
});

test('setting a shape to what it already is uploads nothing', () => {
  const group = groupOf(3, () => ({ stroke: 'red', strokeEnd: 1 }));
  const [shape] = group.children.filter((child) => child instanceof Shape);
  const uploads = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'needsUpdate');
  let count = 0;
  Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', {
    ...uploads,
    set(value) {
      count += 1;
      uploads.set.call(this, value);
    },
  });
  const uploadsAfter = (properties) => {
    count = 0;
    shape.set(properties);
    group.updateMatrixWorld();
    return count;
  };
  try {
    assert.equal(uploadsAfter({ strokeEnd: 1, opacity: 1, stroke: 'red', path: shape.path }), 0);
    assert.equal(uploadsAfter({ strokeEnd: 0.5 }), 1);
    const fill = new THREE.Color(1, 0, 0);
    assert.equal(uploadsAfter({ fill }), 1);
    // The same colour object, changed in place.
    fill.set(0, 1, 0);
    assert.equal(uploadsAfter({ fill }), 1);
  } finally {
    Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', uploads);
  }
  group.dispose();
});

test('a material that cannot be made is reported once, and only its own shapes draw nothing', () => {
  const failure = new Error('material failed');
  let attempts = 0;
  const broken = defineShapeMaterial(() => {
    attempts += 1;
    throw failure;
  });
  const group = groupOf(3);
  const middle = group.children.filter((child) => child instanceof Shape)[1];
  middle.set({ material: broken });
  const lone = new Shape({ path: square, material: broken });
  const reports = reportsOf(() => {
    for (let frame = 0; frame < 3; frame += 1) {
      group.updateMatrixWorld();
      lone.updateMatrixWorld();
    }
  });
  assert.deepEqual(reports, [failure], 'the traversal of a render never throws it');
  assert.equal(attempts, 1);
  assert.deepEqual(
    draws(group).map((draw) => draw.material.visible),
    [true, false, true],
  );
  middle.set({ material: undefined });
  group.updateMatrixWorld();
  assert.ok(draws(group).every((draw) => draw.material.visible));
  group.dispose();
  lone.dispose();
});

test('render order sorts shapes and equal orders keep the scene order', () => {
  const group = new ShapeGroup();
  const special = [0, 1, 2].map(() => defineShapeMaterial(({ createDefaultMaterial }) => createDefaultMaterial()));
  for (const [index, renderOrder] of [2, 0, 1].entries()) {
    const shape = new Shape({ path: square, material: special[index] });
    shape.renderOrder = renderOrder;
    shape.position.x = index * 100;
    group.add(shape);
  }
  group.updateMatrixWorld();
  assert.deepEqual(
    draws(group).map((draw) => Math.round(draw.geometry.boundingBox.min.x)),
    [100, 200, 0],
  );
  group.dispose();
});

test('clearing, copying and disposing keep shapes and draws in step', () => {
  const group = groupOf(3);
  const copy = group.clone();
  copy.updateMatrixWorld();
  assert.equal(copy.children.filter((child) => child instanceof Shape).length, 3);
  assert.equal(draws(copy).length, 1);
  assert.notEqual(draws(copy)[0], draws(group)[0]);
  group.clear();
  group.updateMatrixWorld();
  assert.equal(draws(group).length, 0);
  group.add(new Shape({ path: square }));
  group.updateMatrixWorld();
  assert.deepEqual(draws(group).map(instances), [1]);
  group.dispose();
  group.dispose();
  assert.equal(draws(copy)[0].geometry.instanceCount, 3);
  copy.dispose();
  const shape = new Shape({ path: square });
  shape.dispose();
  assert.throws(() => shape.set({ opacity: 1 }), /disposed/);
});

test('wrong properties throw where they are written and leave the shape as it was', () => {
  const shape = new Shape({ path: square, strokeWidth: 3 });
  assert.throws(() => new Shape({}), GlyphInputError);
  assert.throws(() => shape.set({ strokeWidth: -1 }), GlyphInputError);
  assert.throws(() => shape.set({ strokeEnd: NaN }), GlyphInputError);
  assert.throws(() => shape.set({ strokeDash: [1] }), GlyphInputError);
  assert.throws(() => shape.set({ colour: 'red' }), GlyphInputError);
  assert.equal(shape.properties.strokeWidth, 3);
  shape.set({ strokeWidth: undefined });
  assert.equal(shape.properties.strokeWidth, 1);
  shape.dispose();
});

test('a ray hits the ink of a shape and nothing else of its box', () => {
  const ring = new Shape({ path: path('M0 0H30V30H0ZM10 10V20H20V10Z') });
  ring.updateMatrixWorld();
  const hits = (x, y) =>
    new THREE.Raycaster(new THREE.Vector3(x, y, 50), new THREE.Vector3(0, 0, -1)).intersectObject(ring, true).length;
  assert.equal(hits(5, -5), 1);
  assert.equal(hits(15, -15), 0, 'the hole');
  assert.equal(hits(5, 5), 0, 'the path runs down from its origin');
  ring.set({ fill: null, stroke: 'red', strokeWidth: 4 });
  assert.equal(hits(5, 1), 1);
  assert.equal(hits(5, -5), 0);
  ring.dispose();
});

test('an Svg places its shapes as the document does and finds them by id', () => {
  const drawing = new Svg(
    `<svg viewBox="10 10 50 50"><g id="pair" transform="translate(20 30) scale(2)">
      <rect width="5" height="5"/><rect x="5" width="5" height="5"/></g>
      <path id="skewed" d="M0 0H9V9Z" transform="skewX(30)"/></svg>`,
  );
  drawing.updateMatrixWorld();
  assert.equal(draws(drawing).length, 1);
  assert.equal(drawing.byId('pair').length, 2);
  const [first] = drawing.byId('pair');
  assert.deepEqual(first.position.toArray(), [10, -20, 0]);
  assert.deepEqual(first.scale.toArray(), [2, 2, 1]);
  const [skewed] = drawing.byId('skewed');
  assert.ok(Math.abs(skewed.matrix.elements[4] + Math.tan(Math.PI / 6)) < 1e-9);
  skewed.set({ fill: 'red' });
  const copy = drawing.clone();
  assert.equal(copy.byId('skewed')[0].properties.fill, 'red');
  assert.ok(Math.abs(copy.byId('skewed')[0].matrix.elements[4] + Math.tan(Math.PI / 6)) < 1e-9);
  drawing.dispose();
  copy.dispose();
});

test('disposing leaves the scene as it is, so a scene may be disposed while it is walked', () => {
  const scene = new THREE.Scene();
  const group = groupOf(3);
  const lone = new Shape({ path: square });
  const drawing = new Svg('<svg viewBox="0 0 10 10"><path d="M0 0H10V10H0Z"/></svg>');
  scene.add(lone, group, drawing);
  scene.updateMatrixWorld();
  const [first, second] = group.children.filter((child) => child instanceof Shape);
  const under = new Shape({ path: square });
  first.add(under);
  first.dispose();
  scene.updateMatrixWorld();
  assert.equal(first.parent, group);
  assert.deepEqual(draws(group).map(instances), [3], 'a live shape under a disposed one is still drawn');
  const ray = new THREE.Raycaster(new THREE.Vector3(5, -5, 10), new THREE.Vector3(0, 0, -1));
  assert.deepEqual(
    ray.intersectObject(first, false).map(({ object }) => object),
    [],
    'a disposed shape is not hit',
  );
  assert.equal(ray.intersectObject(under, false).length, 1);

  scene.traverse((object) => object.dispose?.());
  scene.updateMatrixWorld();
  assert.deepEqual(scene.children, [lone, group, drawing]);
  assert.equal(second.parent, group);
  assert.equal(draws(scene).length, 0);
});

test('every draw of a group is at one depth for the renderer, and each is culled by its own box', () => {
  const group = groupOf(600);
  const found = draws(group);
  assert.equal(found.length, 3);
  // Three sorts transparent draws by their geometry's sphere, and by id where that is equal.
  assert.equal(new Set(found.map((draw) => draw.geometry.boundingSphere)).size, 1);
  const centers = found.map((draw) => draw.boundingSphere.center.x);
  assert.ok(centers[0] < centers[1] && centers[1] < centers[2]);
  group.dispose();
});

test('a render order given later places a lone shape and a whole group', () => {
  const lone = new Shape({ path: square });
  lone.updateMatrixWorld();
  lone.renderOrder = 5;
  lone.frustumCulled = false;
  lone.updateMatrixWorld();
  assert.deepEqual([draws(lone)[0].renderOrder, draws(lone)[0].frustumCulled], [5, false]);
  const group = groupOf(300);
  group.renderOrder = 7;
  group.updateMatrixWorld();
  assert.deepEqual(
    draws(group).map(({ renderOrder }) => renderOrder),
    [7, 7],
  );
  lone.dispose();
  group.dispose();
});

test('a camera sees the layers a shape is in', () => {
  const group = groupOf(4, (index) => ({ strokeWidth: index }));
  const shapes = group.children.filter((child) => child instanceof Shape);
  shapes[2].layers.set(1);
  group.updateMatrixWorld();
  assert.deepEqual(
    draws(group).map(({ layers }) => layers.mask),
    [1, 2, 1],
  );
  group.dispose();
});

test('a shape that changes groups and changes itself on the way is written where it goes', () => {
  const first = groupOf(1);
  const second = groupOf(1);
  const shape = first.children.find((child) => child instanceof Shape);
  second.add(shape);
  second.updateMatrixWorld();
  shape.set({ fill: '#f00' });
  shape.position.x = 40;
  second.updateMatrixWorld();
  first.add(shape);
  first.updateMatrixWorld();
  const [draw] = draws(first);
  assert.ok(draw.boundingSphere.center.x > 40);
  first.dispose();
  second.dispose();
});

test('a group grows past the shapes it began with, a texture at a time', () => {
  const group = groupOf(1);
  const states = () => draws(group)[0].states.image;
  const before = states().height * states().width;
  for (let index = 1; index < 100; index += 1) {
    const shape = new Shape({ path: square });
    shape.position.x = index * 20;
    group.add(shape);
  }
  group.updateMatrixWorld();
  assert.equal(instances(draws(group)[0]), 100);
  assert.ok(states().height * states().width > before);
  group.dispose();
});

test('shapes under a disposed group draw by themselves', () => {
  const group = groupOf(1);
  const shape = group.children.find((child) => child instanceof Shape);
  group.dispose();
  const late = new Shape({ path: square });
  group.add(late);
  late.updateMatrixWorld();
  assert.equal(draws(late).length, 1);
  shape.dispose();
  late.dispose();
});

test('copies keep their class, what was added to a drawing and what was taken from it', () => {
  class Named extends Shape {}
  assert.ok(new Named({ path: square }).clone() instanceof Named);
  const drawing = new Svg('<svg><rect id="a" width="1" height="1"/><rect id="b" width="1" height="1"/></svg>');
  drawing.byId('a')[0].removeFromParent();
  drawing.add(new THREE.Group());
  const copy = drawing.clone();
  assert.equal(copy.children.length, drawing.children.length);
  assert.equal(copy.children.filter((child) => child instanceof Shape).length, 1);
});

test('a scene is taken down as Three users do, materials and all', () => {
  const scene = new THREE.Scene();
  scene.add(groupOf(2, () => ({ material: defineShapeMaterial(() => new THREE.MeshBasicNodeMaterial()) })));
  scene.updateMatrixWorld();
  assert.doesNotThrow(() =>
    scene.traverse((object) => {
      object.geometry?.dispose();
      object.material?.dispose();
    }),
  );
});

test('a misspelled or unknown value throws', () => {
  assert.throws(() => new Shape({ path: square, strokeCap: 'rounded' }), GlyphInputError);
  assert.throws(() => new Shape({ path: square, strokewidth: 2 }), GlyphInputError);
});

test('of shapes in one plane, a ray hits the one painted last first', () => {
  const group = groupOf(300, () => ({}));
  const shapes = group.children.filter((child) => child instanceof Shape);
  for (const shape of shapes) shape.position.x = 0;
  group.position.set(300, -200, 40);
  group.rotation.set(0.7, 0.4, 0.2);
  group.scale.setScalar(0.3);
  // Alone in front of the others, by as little as a real scene would have.
  shapes[7].position.z = 0.01;
  group.updateMatrixWorld();
  const target = group.localToWorld(new THREE.Vector3(5, -5, 0));
  const origin = new THREE.Vector3(310, -190, 90);
  const raycaster = new THREE.Raycaster(origin, target.clone().sub(origin).normalize());
  // React Three Fiber casts at each object by itself and sorts what comes back by distance.
  const hits = () =>
    shapes
      .flatMap((shape) => raycaster.intersectObject(shape))
      .sort((left, right) => left.distance - right.distance)
      .map(({ object }) => shapes.indexOf(object));
  const expected = [7, ...shapes.keys().filter((index) => index !== 7)];
  assert.deepEqual(hits(), [7, ...expected.slice(1).toReversed()]);
  assert.deepEqual(
    raycaster.intersectObject(group).map(({ object }) => shapes.indexOf(object)),
    hits(),
  );
  const [nearest] = raycaster.intersectObject(shapes[299]);
  assert.ok(Math.abs(nearest.distance - origin.distanceTo(nearest.point)) < 1e-5);

  shapes[0].renderOrder = 1;
  group.updateMatrixWorld();
  assert.deepEqual(hits().slice(0, 2), [7, 0]);
  group.dispose();
});
