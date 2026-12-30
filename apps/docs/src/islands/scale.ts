import { n, pick, type IslandData } from './kinds.js';

export const scale: IslandData = {
  slug: 'scale',
  title: 'Scale',
  about: 'Thousands of texts in a handful of draws, and letters that move on their own.',
  drawing: 'scaffold',
  exhibits: [
    {
      slug: 'groups',
      title: 'Groups',
      summary: 'Texts in one group share their draws, wherever they stand.',
      use: 'Map labels, name tags, charts.',
      note: 'Fonts, formats and materials that differ start another draw.',
      params: [n('count', 60, 1, 160, 1)],
      show: /createTextGroup|<TextGroup/gu,
      code: `const x = (i) => (i % 10) * 1.4;
const y = (i) => -Math.floor(i / 10) * 0.55;
const faint = (i) => 0.3 + (i % 7) / 10;

<TextGroup>
  {Array.from({ length: $count }, (_, i) => (
    <Text
      key={i}
      font={inter}
      position={[x(i), y(i), 0]}
      style={{ fontSize: 0.4, opacity: faint(i) }}
    >
      {'No. ' + i}
    </Text>
  ))}
</TextGroup>`,
      covers: 'three#TextGroup react#TextGroup vue#TextGroup three/typegpu#TextGroup',
    },
    {
      slug: 'order',
      title: 'Order',
      summary: 'The group’s render order applies to the texts it contains.',
      use: 'Keeping labels above a panel at the same depth.',
      note: 'Set renderOrder on the TextGroup. A plain group’s is not read.',
      params: [n('front', 9, 6, 9, 1)],
      show: /renderOrder|render-order|Container3D|addChild/gu,
      code: `const under = { fontSize: 4, color: silver };
const over = { fontSize: 4, color: gold };

<TextGroup renderOrder={8}>
  <Text font={black} style={under}>
    Under
  </Text>
</TextGroup>
<TextGroup renderOrder={$front}>
  <Text
    font={black}
    position={[2, -1.6, 0]}
    style={over}
  >
    Over
  </Text>
</TextGroup>`,
      covers: '',
    },
    {
      slug: 'batching',
      title: 'Batching',
      summary: 'Glyph can batch text automatically or through explicit text groups.',
      use: 'Groups that move as one against groups whose texts all move.',
      note: 'auto is right until you have measured otherwise.',
      params: [pick('batching', 'auto', 'auto', 'shared', 'group')],
      show: /batching|<pixiContainer3D|position|createText\(/gu,
      code: `<TextGroup batching="$batching">
  {[0, 1, 2, 3].map((i) => (
    <Text
      key={i}
      font={serif}
      position={[Math.sin(time + i), -i * 2, 0]}
      style={{ fontSize: 1.6 }}
    >
      {'Row ' + i}
    </Text>
  ))}
</TextGroup>`,
      covers: '',
    },
    {
      slug: 'split',
      title: 'Split',
      summary: 'Glyph transforms let you move the letters of a line independently.',
      use: 'Entrances, explosions, letters on a curve.',
      note: 'The split is a copy, and it is yours to dispose. The text it came from is free to change.',
      params: [n('lift', 0.7, 0, 2), n('speed', 3, 0, 8, 0.1)],
      show: /split\(\)|makeTranslation|setMatrixAt/gu,
      code: `const word = three.createText({
  font: serif,
  text: 'Letters',
  style: { fontSize: 3.4 },
});
word.position.set(1, -1.6, 0);
scene.add(word);
glyph.shape();
const [letters] = word.split();
scene.add(letters);
word.visible = false;

const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin: { x, y } }, i) => {
    const up = Math.sin(time * $speed - i) * $lift;
    at.makeTranslation(x, y + up, 0);
    letters.setMatrixAt(i, at);
  });
}`,
      covers:
        'three#Glyphs three#localToWorldMatrix three#worldToLocalMatrix three/typegpu#Glyphs three/typegpu#localToWorldMatrix three/typegpu#worldToLocalMatrix',
    },
    {
      slug: 'handles',
      title: 'Handles',
      summary: 'A handle owns the fonts and the batches of one surface.',
      use: 'Keeping a game world and its display apart, or two canvases on a page.',
      note: 'A name is good for one handle at a time: asking for it again throws. Disposing the handle frees its fonts.',
      params: [],
      code: `import { glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

await glyph.init();
const world = glyph.handle('world', ThreeConfig);
const hud = glyph.handle('hud', ThreeConfig);

const label = world.createText({
  font: Inter,
  text: 'Harbour',
});
scene.add(label);
glyph.shape();`,
      demo: `<Text font={black} style={{ fontSize: 2.4 }}>world</Text>
<Text font={inter} position={[0, -4, 0]} style={{ fontSize: 1.6, color: gold }}>hud</Text>`,
      covers:
        '#glyph three#ThreeConfig three#defineThreeConfig three/typegpu#ThreeConfig three/typegpu#defineThreeConfig',
    },
    {
      slug: 'on-demand',
      title: 'On demand',
      summary: 'Draw a frame only when some text needs one.',
      use: 'Pages that sit still between clicks, and laptops on battery.',
      note: 'It is set for each root. In React Three Fiber, frameloop="demand" does it for you.',
      params: [n('every', 1.6, 0.4, 3)],
      code: `let waiting = false;

three.onInvalidate = () => {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() => {
    waiting = false;
    renderer.render(scene, camera);
  });
};

label.text = 'Saved'; // draws one frame`,
      demo: `const turn = Math.floor(time / $every);
<Text font={black} position={[0, -0.6, 0]} style={{ fontSize: 3, color: gold }}>{['Saved', 'Edited', 'Saving'][turn % 3]}</Text>
{Array.from({ length: 48 }, (_, i) => {
  const beat = Math.floor(time * 10) - 47 + i;
  const drawn = Math.floor(beat / 10 / $every) !== Math.floor((beat - 1) / 10 / $every);
  return <Shape key={i} path={path((pen) => pen.rect(0, drawn ? -2 : -0.25, drawn ? 0.16 : 0.07, drawn ? 2 : 0.25))} position={[i * 0.295, -7.4, 0]} fill={drawn ? gold : silver} />;
})}`,
      covers: '',
    },
    {
      slug: 'capacity',
      title: 'Capacity',
      summary: 'Say how the store of letters grows when more text arrives.',
      use: 'Long documents, or a display with a hard budget.',
      note: 'Past a fixed size the last good text stays, and the render throws once with the size it needs.',
      params: [pick('policy', 'chunk', 'chunk', 'grow', 'fixed'), n('speed', 6, 1, 20, 1)],
      code: `import { defineThreeConfig } from '@pmndrs/glyph/three';

const Pages = defineThreeConfig({
  capacity: { size: 4096, policy: '$policy' },
});
const three = glyph.handle('pages', Pages);

// chunk: grows in steps of this size
// grow:  holds just what there is
// fixed: never holds more than this
three.gpuBytes;`,
      demo: `const all = 'abcdefghijklmnopqrstuvwxyzabcdefghij';
const wanted = Math.min(36, 1 + (Math.floor(time * $speed) % 46));
const policy = '$policy';
const held = policy === 'fixed' ? Math.min(12, wanted) : wanted;
const room = policy === 'grow' ? held : policy === 'fixed' ? 12 : Math.ceil(held / 12) * 12;
{Array.from({ length: room }, (_, i) => (
  <Shape key={i} path={path('M0.1 0H1')} position={[(i % 12) * 1.18, -2.3 - Math.floor(i / 12) * 2.6, 0]} fill={null} stroke={i < held ? gold : silver} strokeWidth={0.08} />
))}
{all.slice(0, held).split('').map((letter, i) => (
  <Text key={i} font={serif} position={[(i % 12) * 1.18 + 0.1, -0.2 - Math.floor(i / 12) * 2.6, 0]} style={{ fontSize: 1.35 }}>{letter}</Text>
))}
{policy === 'fixed' && wanted > 12 ? <Shape path={path('M0 0L1 1M1 0L0 1')} position={[0.1, -3.6, 0]} fill={null} stroke={pink} strokeWidth={0.2} strokeCap="round" /> : null}`,
      covers: '',
    },
  ],
};
