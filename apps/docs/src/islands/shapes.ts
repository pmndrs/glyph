import { n, pick, type IslandData } from './kinds.js';

export const shapes: IslandData = {
  slug: 'shapes',
  title: 'Shapes',
  about: 'Draw vector paths and imported SVG artwork. Style, trim, and animate the strokes in the scene.',
  drawing: 'truss',
  exhibits: [
    {
      slug: 'shape',
      title: 'Shape',
      summary: 'Give `Shape` a `path` and set its `fill`, `stroke`, or both.',
      use: 'Icons, diagrams, rules and panels beside your text.',
      note: 'Paths use SVG’s axes: y points down.',
      params: [n('width', 0.25, 0, 1), n('fill', 0.3, 0, 1)],
      code: `<Shape
  path={path('M7 0L13 8H1Z')}
  fill={gold}
  fillOpacity={$fill}
  stroke={white}
  strokeWidth={$width}
  strokeJoin="round"
/>`,
      covers: 'three/shape#Shape react/shape#Shape',
    },
    {
      slug: 'path',
      title: 'Path',
      summary: 'Create a reusable path from SVG path data or build one with drawing commands in `path()`.',
      use: 'Any outline, from a file or worked out in code.',
      note: 'Make a path once and share it. Shapes with one path share its data.',
      params: [n('points', 9, 3, 24, 1), n('inner', 0.5, 0.1, 1)],
      code: `const star = path((pen) => pen.polygon(
  Array.from({ length: $points * 2 }, (_, i) => [
    Math.sin(i / $points * Math.PI) * (i % 2 ? $inner : 1) * 4.2,
    -Math.cos(i / $points * Math.PI) * (i % 2 ? $inner : 1) * 4.2,
  ]).flat(),
));

<Shape path={star} position={[7, -4.4, 0]} fill={gold} />`,
      covers: 'shape#path',
    },
    {
      slug: 'fill-rule',
      title: 'Fill rule',
      summary: 'Set `fillRule` to `evenodd` or `nonzero` to control how overlapping contours are filled.',
      use: 'Artwork from tools that expect evenodd.',
      note: 'nonzero is the default, in SVG and here.',
      params: [pick('rule', 'evenodd', 'evenodd', 'nonzero')],
      code: `<Shape
  path={path('M7 0L9.6 8L2.8 3H11.2L4.4 8Z')}
  fill={gold}
  fillRule="$rule"
/>`,
      covers: '',
    },
    {
      slug: 'dash',
      title: 'Dashes',
      summary: 'Set `strokeDash` to a dash and gap length. Animate `strokeDashOffset` to move the pattern.',
      use: 'Routes, selections, marching borders.',
      note: 'A dash is one pair: how long, and how far apart.',
      params: [n('width', 0.5, 0.05, 1.4), n('dash', 0.9, 0.05, 5), n('gap', 0.9, 0, 5), n('speed', 1.5, -8, 8, 0.1)],
      code: `<Shape
  path={path('M1 7C1 -4 7 13 13 1')}
  fill={null}
  stroke={gold}
  strokeWidth={$width}
  strokeCap="round"
  strokeDash={[$dash, $gap]}
  strokeDashOffset={-time * $speed}
/>`,
      covers: '',
    },
    {
      slug: 'joins',
      title: 'Joins and caps',
      summary: 'Use `strokeJoin` to shape corners and `strokeCap` to shape the ends of open strokes.',
      use: 'Matching a drawing to the weight of the type beside it.',
      note: 'A miter longer than strokeMiterLimit becomes a bevel, as in SVG.',
      params: [
        pick('join', 'miter', 'miter', 'round', 'bevel'),
        pick('cap', 'butt', 'butt', 'round', 'square'),
        n('width', 1.1, 0.1, 2),
      ],
      code: `<Shape
  path={path('M1 7L5 1L9 7L13 1')}
  fill={null}
  stroke={silver}
  strokeWidth={$width}
  strokeJoin="$join"
  strokeCap="$cap"
/>
<Shape
  path={path('M1 7L5 1L9 7L13 1')}
  fill={null}
  stroke={gold}
  strokeWidth={0.05}
/>`,
      covers: '',
    },
    {
      slug: 'trim',
      title: 'Trim',
      summary: 'Set `strokeStart` and `strokeEnd` to fractions of the path length to show part of each contour.',
      use: 'Signatures, diagrams that sketch themselves, progress rings.',
      note: 'Every contour is trimmed by the same share of its own length.',
      params: [n('start', 0, 0, 1, 0.01), n('end', 0.8, 0, 1, 0.01)],
      code: `<Shape
  path={path((pen) => pen.ellipse(7, 4, 6, 3.6).ellipse(7, 4, 3, 1.8))}
  fill={null}
  stroke={gold}
  strokeWidth={0.3}
  strokeCap="round"
  strokeStart={$start}
  strokeEnd={$end}
/>`,
      covers: '',
    },
    {
      slug: 'hairline',
      title: 'Hairlines',
      summary: 'Set `strokeUnits` to `pixel` to keep the stroke width in device pixels as the shape scales.',
      use: 'Technical drawing, wireframes, selection outlines.',
      note: 'These are device pixels, so a sharp screen draws them finer.',
      params: [n('pixels', 1.5, 0.5, 8, 0.5)],
      code: `{[0.5, 1, 2, 4].map((size, i) => (
  <Shape
    key={i}
    path={path((pen) => pen.ellipse(0, 0, 1))}
    position={[7, -4.4, 0]}
    scale={size}
    fill={null}
    stroke={gold}
    strokeUnits="pixel"
    strokeWidth={$pixels}
  />
))}`,
      covers: '',
    },
    {
      slug: 'along',
      title: 'Along a path',
      summary: 'Use `path.length` and `pointAt()` to place objects at distances along a path.',
      use: 'Moving something along a line, or spacing marks evenly.',
      note: 'The answer has a direction too, for turning what you place.',
      params: [n('count', 14, 2, 40, 1)],
      show: /pointAt/gu,
      code: `const road = path('M1 7C1 -4 7 13 13 1');
<Shape path={road} fill={null} stroke={silver} strokeWidth={0.06} />
{Array.from({ length: $count }, (_, i) =>
  road.pointAt((i / $count * road.length + time) % road.length)
).map((at, i) => (
  <Shape
    key={i}
    path={path((pen) => pen.ellipse(0, 0, 0.2))}
    position={[at.x, -at.y, 0]}
    fill={gold}
  />
))}`,
      covers: '',
    },
    {
      slug: 'svg',
      title: 'SVG',
      summary: 'Load supported SVG artwork as scene shapes and find individual parts by their SVG IDs.',
      use: 'Logos, icons and illustrations from a design tool.',
      note: 'byId() finds the shapes of an element or a group by its id.',
      params: [n('scale', 0.42, 0.1, 0.8, 0.01)],
      show: /<svg|(?:new |<|create|new Pixi3D)Svg\b/gu,
      code: `const mark = \`<svg viewBox="0 0 24 20">
  <rect width="20" height="20" fill="#fef8f4" />
  <rect x="3" y="3" width="14" height="14" fill="#0d0d0d" />
  <circle id="dot" cx="10" cy="10" r="4" fill="#e8b64c" />
</svg>\`;

<Svg source={mark} scale={$scale} />`,
      covers: 'three/shape#Svg react/shape#Svg',
    },
    {
      slug: 'parse',
      title: 'Parse SVG',
      summary: 'Use `parseSvg()` to read supported SVG paths, styles, and the view box without a renderer.',
      use: 'Checking or changing a drawing before it is shown.',
      note: 'Text, images, filters and masks are left out. A gradient is painted in the colour of its first stop.',
      params: [],
      show: /parseSvg\(|drawing\.shapes(?!\.)/gu,
      code: `const drawing = parseSvg(\`<svg viewBox="0 0 10 6">
  <path d="M0 6L5 0L10 6Z" fill="gold" />
</svg>\`);

{drawing.shapes.map((shape, i) => (
  <Shape key={i} path={shape.path} fill={gold} />
))}
<Text position={[0, -7, 0]} style={{ fontSize: 0.8, color: silver }}>
  {drawing.shapes.length + ' shape, ' + drawing.viewBox.width + ' wide'}
</Text>`,
      covers: 'shape#parseSvg',
    },
    {
      slug: 'group',
      title: 'Shape group',
      summary: 'Use `ShapeGroup` to batch compatible shapes while preserving their drawing order.',
      use: 'Charts, maps, thousands of icons.',
      note: 'A change of material starts another draw. A change of colour does not.',
      params: [n('count', 180, 1, 400, 1)],
      show: /ShapeGroup/gu,
      code: `<ShapeGroup>
  {Array.from({ length: $count }, (_, i) => (
    <Shape
      key={i}
      path={dot}
      position={[(i % 25) * 0.56, -Math.floor(i / 25) * 0.56, 0]}
      scale={0.6 + 0.4 * Math.sin(time * 2 + i * 0.4)}
      fill={i % 3 ? silver : gold}
    />
  ))}
</ShapeGroup>`,
      covers: 'three/shape#ShapeGroup react/shape#ShapeGroup',
    },
    {
      slug: 'material',
      title: 'Shape material',
      summary: 'Use `defineShapeMaterial()` for custom shading. Pass per-shape numbers through `data`.',
      use: 'Metal, glow, gradients, a light that runs along a line.',
      note: 'data gives each shape four numbers of its own for the material to read.',
      params: [n('glow', 0.6, 0, 3), n('spark', 5, 0, 10, 0.1)],
      code: `const leaf = defineShapeMaterial(({ shader }) => {
  const material = new MeshLambertNodeMaterial();
  material.positionNode = shader.position;
  material.colorNode = shader.color;
  material.emissiveNode = shader.color.mul(shader.data.x);
  material.opacityNode = shader.opacity;
  return material;
});

<Shape
  path={ring}
  material={leaf}
  data={[$glow, time * 6, $spark, 0]}
/>`,
      demo: `<Shape path={ring} fill={null} stroke={gold} strokeWidth={0.5} data={[$glow, (time * 6) % 26, $spark, 0]} />`,
      covers: 'three/shape#defineShapeMaterial',
    },
  ],
};
