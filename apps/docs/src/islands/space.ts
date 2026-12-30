import { n, pick, type IslandData } from './kinds.js';

export const space: IslandData = {
  slug: 'space',
  title: 'Space',
  about: 'Place text in 3D. Control how it faces the camera, interacts with depth, and stays within culling bounds.',
  drawing: 'bridge',
  exhibits: [
    {
      slug: 'place',
      title: 'Placement',
      summary: 'Set `position`, `rotation`, and `scale` on a text object as you would on other scene objects.',
      use: 'Signs, titles and names that belong to a world and not to the screen.',
      note: 'The first line’s top left corner sits on the position. Set an anchor to turn about the middle.',
      params: [n('turn', 0.7, -1.5, 1.5), n('gap', 2.4, 0, 4, 0.1)],
      show: /position|rotation/gu,
      code: `{['Behind', 'Between', 'Before'].map((word, i) => (
  <Text
    key={i}
    font={black}
    position={[0.4 + i * 1.2, -2 - i * 2, (i - 1) * $gap]}
    rotation={[0, $turn, 0]}
    style={{ fontSize: 2.3, color: [silver, white, gold][i] }}
  >
    {word}
  </Text>
))}`,
      covers: '',
    },
    {
      slug: 'angle',
      title: 'At an angle',
      summary: 'Orient text on a scene surface. Slug evaluates the glyph curves at the current viewing angle.',
      use: 'Floors, roads, walls, anything that runs away from the camera.',
      note: 'Slug and MSDF find their edges per pixel, so there are no smaller pictures to blur into.',
      params: [n('turn', 1.1, -1.5, 1.5, 0.01), n('size', 1, 0.5, 1.6)],
      show: /rotation/gu,
      code: `<Text
  font={serif}
  position={[3.4, -3.4, 2]}
  rotation={[0, $turn, 0]}
  constraints={{ width: { mode: 'exact', size: 12 } }}
  layout={{ align: 'justify', maxLines: 5 }}
  style={{ fontSize: $size, lineHeight: 1.2 }}
>
  {copy}
</Text>`,
      covers: '',
    },
    {
      slug: 'labels',
      title: 'Labels',
      summary: 'Use a `TextGroup` to batch compatible labels while positioning each label independently.',
      use: 'Maps, charts, star fields, names over a crowd.',
      note: 'Labels that share a font and a material share a draw, however many there are.',
      params: [n('count', 14, 1, 24, 1), n('size', 0.62, 0.3, 1, 0.02)],
      show: /anchor|createTextGroup|<TextGroup/gu,
      code: `const names = ['Vega', 'Deneb', 'Altair', 'Rigel', 'Mira'];
const x = (i) => 7 + Math.cos(i * 2.4) * Math.sqrt(i) * 1.5;
const y = (i) => -4.8 + Math.sin(i * 2.4) * Math.sqrt(i) * 0.85;

<TextGroup>
  {Array.from({ length: $count }, (_, i) => (
    <Text
      key={i}
      font={inter}
      position={[x(i), y(i) + 0.3, 0.2]}
      constraints={{ anchor: { x: 'center', y: 'bottom' } }}
      style={{ fontSize: $size }}
    >
      {names[i % 5]}
    </Text>
  ))}
</TextGroup>
{Array.from({ length: $count }, (_, i) => (
  <Shape
    key={i}
    path={path((pen) => pen.ellipse(0, 0, 0.14))}
    position={[x(i), y(i), 0]}
    fill={gold}
  />
))}`,
      covers: '',
    },
    {
      slug: 'billboard',
      title: 'Face the camera',
      summary: 'Copy the camera’s orientation to a label to keep it facing the viewer.',
      use: 'Names over heads, prices on parts, notes on a model.',
      note: 'Copying the camera’s quaternion is right when nothing above the label is turned.',
      params: [pick('facing', 'true', 'true', 'false')],
      show: /quaternion/gu,
      code: `const label = three.createText({
  font: black,
  text: 'Look at me',
  style: { fontSize: 1.8, color: gold },
  constraints: { anchor: { x: 'center', y: 'middle' } },
});
const wall = three.createText({
  font: black,
  text: 'I stay put',
  style: { fontSize: 1.8, color: silver },
  constraints: { anchor: { x: 'center', y: 'middle' } },
});
scene.add(label, wall);
wall.position.set(7, -6.6, 0);
wall.rotation.y = 0.9;

function frame(time) {
  label.position.set(7 + Math.sin(time) * 2, -2, 0);
  if ($facing) label.quaternion.copy(camera.quaternion);
}`,
      covers: '',
    },
    {
      slug: 'depth',
      title: 'Depth',
      summary: 'Enable `depthTest` on the text material to let closer geometry hide the text.',
      use: 'Signs in a world, words that weave through an object.',
      note: 'Text ignores depth until a material turns depthTest on.',
      params: [pick('test', 'true', 'true', 'false'), n('turn', 0.9, -1.4, 1.4)],
      show: /depthTest|hidden[},]/gu,
      code: `const solid = defineShapeMaterial((context) => {
  const material = context.createDefaultMaterial();
  material.depthWrite = true;
  material.alphaTest = 0.5;
  return material;
});
const hidden = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  material.depthTest = $test;
  return material;
});

<Shape
  path={path((pen) => pen.ellipse(0, 0, 2.6))}
  material={solid}
  position={[7, -4.4, 0]}
  fill={gold}
/>
<Text
  font={black}
  material={hidden}
  position={[7, -4.4, 0]}
  rotation={[0, $turn, 0]}
  constraints={{ anchor: { x: 'center', y: 'middle' } }}
  style={{ fontSize: 2.4 }}
>
  THROUGH
</Text>`,
      covers: '',
    },
    {
      slug: 'culling',
      title: 'Culling',
      summary: 'Add `boundsPadding` when a material moves glyphs beyond their layout bounds.',
      use: 'Any material that moves letters outside the box they were laid out in.',
      note: 'Without boundsPadding, moved letters vanish when their old box leaves the view.',
      params: [n('reach', 1.4, 0, 2.4), n('padding', 1.4, 0, 2.4)],
      show: /boundsPadding|positionNode/gu,
      code: `const thrown = defineTextMaterial(
  (context) => {
    const material = context.createDefaultMaterial();
    const beat = sin(context.position.x.mul(1.7).add(time.mul(2)));
    material.positionNode = context.position.add(
      vec3(0, beat.mul($reach), 0),
    );
    return material;
  },
  { boundsPadding: $padding },
);
<Text
  ref={word}
  font={black}
  material={thrown}
  position={[1.2, -3, 0]}
  style={{ fontSize: 2.6 }}
>
  Thrown
</Text>
const { width, height } = word.measure();
<Shape
  path={path((pen) =>
    pen.rect(0, 0, width + $padding * 2, height + $padding * 2))}
  position={[1.2 - $padding, $padding - 3, 0]}
  fill={null}
  stroke={$padding < $reach ? pink : lime}
  strokeWidth={0.05}
/>`,
      covers: '',
    },
  ],
};
