import { n, pick, type IslandData } from './kinds.js';

export const flow: IslandData = {
  slug: 'flow',
  title: 'Flow',
  about: 'Fit text inside regions and reserve space for illustrations or objects with exclusions.',
  drawing: 'bridge',
  exhibits: [
    {
      slug: 'around',
      title: 'Around',
      summary:
        'Set `exclusions` on a flow region to wrap lines around obstacles. Update their bounds as the obstacles move.',
      use: 'Copy that makes room for a picture, a cursor or a model.',
      note: 'Each exclusion needs a key of its own. It tells one from another between frames.',
      params: [n('radius', 1.8, 0.6, 3, 0.1), n('margin', 0.3, 0, 1)],
      show: /exclusions|flow: around/gu,
      code: `const x = 7 + Math.sin(time * 0.7) * 3.4;
const y = 4 + Math.cos(time * 0.9) * 1.4;
const ring = Array.from({ length: 20 }, (_, i) => [
  x + Math.cos(i / 20 * 6.283) * $radius,
  y + Math.sin(i / 20 * 6.283) * $radius,
]);

<Text
  font={serif}
  style={{ fontSize: 0.72, lineHeight: 1.3 }}
  flow={{ regions: [{
    key: 'page',
    shape: { kind: 'rectangle', bounds: [0, 0, 14, 9] },
    exclusions: [{
      key: 'rock',
      shape: { kind: 'polygon', vertices: ring },
      marginInline: $margin,
    }],
  }] }}
>
  {copy}
</Text>
<Shape
  path={path((pen) => pen.ellipse(0, 0, $radius))}
  position={[x, -y, 0]}
  fill={gold}
/>`,
      covers: '',
    },
    {
      slug: 'regions',
      title: 'Regions',
      summary: 'List `flow.regions` in reading order to continue a paragraph from one region into the next.',
      use: 'Magazine layouts, panels on a wall, pages of a book.',
      note: 'The order of the list is the reading order, wherever the boxes sit.',
      params: [n('drop', 2.5, 0, 5, 0.1), n('width', 6, 3, 7, 0.1)],
      show: /regions/gu,
      code: `<Text
  font={serif}
  style={{ fontSize: 0.7, lineHeight: 1.3 }}
  flow={{ regions: [
    { key: 'left', shape: {
      kind: 'rectangle',
      bounds: [0, 0, $width, 9],
    } },
    { key: 'right', shape: {
      kind: 'rectangle',
      bounds: [$width + 1, $drop, 14, 9],
    } },
  ] }}
>
  {copy}
</Text>`,
      covers: '',
    },
    {
      slug: 'shape',
      title: 'Shaped',
      summary: 'Pass a polygon as a flow region to fit lines within its edges.',
      use: 'Badges, posters, copy that fills a silhouette.',
      note: 'Rings close themselves. Do not repeat the first point.',
      params: [n('waist', 4, 0.5, 7, 0.1)],
      show: /regions/gu,
      code: `<Text
  font={serif}
  layout={{ align: 'justify' }}
  style={{ fontSize: 0.62, lineHeight: 1.25 }}
  flow={{ regions: [{
    key: 'glass',
    shape: { kind: 'polygon', vertices: [
      [0, 0], [14, 0],
      [7 + $waist / 2, 4.5], [14, 9],
      [0, 9], [7 - $waist / 2, 4.5],
    ] },
  }] }}
>
  {copy}
</Text>`,
      covers: '',
    },
    {
      slug: 'sides',
      title: 'Sides',
      summary: 'Set `wrapSide` to use both sides of an exclusion, one side in reading order, or the wider side.',
      use: 'Stopping a line from being cut in two by something narrow.',
      note: 'largest picks the wider side, line by line.',
      params: [pick('side', 'both', 'both', 'inline-start', 'inline-end', 'largest'), n('at', 5, 1, 10, 0.1)],
      show: /exclusions/gu,
      code: `<Text
  font={serif}
  style={{ fontSize: 0.72, lineHeight: 1.3 }}
  flow={{ regions: [{
    key: 'page',
    shape: { kind: 'rectangle', bounds: [0, 0, 14, 9] },
    exclusions: [{
      key: 'post',
      shape: {
        kind: 'rectangle',
        bounds: [$at, 2, $at + 2.6, 7],
      },
      wrapSide: '$side',
      marginInline: 0.3,
    }],
  }] }}
>
  {copy}
</Text>
<Shape
  path={path((pen) => pen.rect($at, 2, 2.6, 5))}
  fill={null}
  stroke={gold}
  strokeWidth={0.07}
/>`,
      covers: '',
    },
    {
      slug: 'project',
      title: 'Projected',
      summary: 'Use `projectTextFlowBounds()` to project a 3D bounding box onto the text plane for an exclusion.',
      use: 'A page that wraps around a model standing in front of it.',
      note: 'The box is in the object’s own space. undefined means it does not cover the text.',
      params: [n('size', 1.7, 0.5, 3, 0.1)],
      code: `const page = { kind: 'rectangle', bounds: [0, 0, 14, 9] };
model.geometry.computeBoundingBox();

const rock = projectTextFlowBounds({
  key: 'rock',
  text,
  camera,
  object: model,
  bounds: model.geometry.boundingBox,
  flowBounds: page.bounds,
});

text.flow = { regions: [{
  key: 'page',
  shape: page,
  exclusions: rock ? [rock] : [],
}] };`,
      demo: `const turn = time * 0.6;
const corners = [0, 1, 2, 3].map((i) => [7 + Math.cos(turn + i * 1.571) * $size * 1.3, 4.5 + Math.sin(turn + i * 1.571) * $size]);
<Text font={serif} style={{ fontSize: 0.72, lineHeight: 1.3 }} flow={{ regions: [{ key: 'page', shape: { kind: 'rectangle', bounds: [0, 0, 14, 9] }, exclusions: [{ key: 'rock', shape: { kind: 'polygon', vertices: corners }, marginInline: 0.3 }] }] }}>{copy}</Text>
<Shape path={path((pen) => pen.polygon(corners.flat()))} fill={null} stroke={gold} strokeWidth={0.08} />`,
      covers:
        'three#projectTextFlowBounds three#projectTextFlowSilhouette three/typegpu#projectTextFlowBounds three/typegpu#projectTextFlowSilhouette',
    },
  ],
};
