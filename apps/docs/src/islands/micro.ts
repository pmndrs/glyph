import { n, type IslandData } from './kinds.js';

/** micro counts in pixels and the board in units of 20 of them. */
const PX = 20;
const said = (words: string, y = -8.1): string =>
  `<Text font={mono} position={[0, ${y}, 0]} style={{ fontSize: 0.62, color: silver }}>${words}</Text>`;

export const microGuide =
  'Glyph micro, the tiny version: text and shapes on plain WebGPU in 4,831 bytes, for games, js13k, demos and embeds where download size matters most.';

export const micro: IslandData = {
  slug: 'micro',
  title: 'micro',
  about: 'Draw kerned text and vector paths in a WebGPU render pass with the small Glyph micro runtime.',
  drawing: 'gate',
  live: 'index.html',
  exhibits: [
    {
      slug: 'size',
      title: '4,831 bytes',
      summary: 'Glyph micro ships its runtime and shaders in 4,831 bytes minified and gzipped. Supply your own font.',
      use: 'Games, demos, embeds and tools where every byte is counted.',
      note: 'That is JavaScript and shaders together, minified and gzipped. Your font is extra.',
      params: [],
      live: 'index.html',
      code: `import { createMicro } from '@pmndrs/glyph/micro';

const micro = await createMicro({
  device,
  format,
  font: '/fonts/inter.efigs.ttf',
});

micro.text('Hello', { size: 96, x: 24, y: 24 });
micro.draw(pass, matrix);`,
      // 41 rows of 117 dots and one of 34.
      demo: `const dots = path((pen) => {
  Array.from({ length: 42 }, (_, row) => pen.moveTo(0, row * 0.12).lineTo(row < 41 ? 13.92 : 3.96, row * 0.12));
});
const on = Math.min(1, (time % 9) / 2.4);
<Text font={black} position={[-0.2, 0.4, 0]} style={{ fontSize: 3.5, color: gold }}>4,831</Text>
<Text font={mono} position={[10.5, -1.95, 0]} style={{ fontSize: 0.95, color: silver }}>bytes</Text>
<Shape path={dots} position={[0, -3.9, 0]} fill={null} stroke={gold} strokeOpacity={0.22} strokeWidth={0.07} strokeCap="round" strokeDash={[0.001, 0.119]} />
<Shape path={dots} position={[0, -3.9, 0]} fill={null} stroke={gold} strokeWidth={0.07} strokeCap="round" strokeDash={[0.001, 0.119]} strokeEnd={on} />`,
      covers: '',
    },
    {
      slug: 'text',
      title: 'Text',
      summary: 'Use `micro.text()` to set kerned text. Set `size` and wrapping `width` in pixels.',
      use: 'Labels, scores, menus and captions in five western languages.',
      note: 'Sizes and places are in pixels, y down. Colour is linear, from 0 to 1.',
      params: [n('size', 40, 16, 80, 1), n('width', 280, 120, 280, 5)],
      live: 'index.html#typing',
      code: `const label = micro.text('Grüße, ça va ? Voilà, señor.', {
  size: $size,
  width: $width,
  align: 'center',
  lineHeight: 1.15,
  color: [1, 0.5, 0.06, 1],
});`,
      demo: `<Text font={inter} position={[0, -0.6, 0]} constraints={{ width: { mode: 'exact', size: $width / ${PX} } }} layout={{ textAlign: 'center' }} style={{ fontSize: $size / ${PX}, lineHeight: 1.15, color: gold }}>Grüße, ça va ? Voilà, señor.</Text>
<Shape path={path((pen) => pen.moveTo(0, 0).lineTo(0, 8).moveTo($width / ${PX}, 0).lineTo($width / ${PX}, 8))} position={[0, -0.4, 0]} fill={null} stroke={silver} strokeOpacity={0.5} strokeWidth={0.05} />`,
      covers: '',
    },
    {
      slug: 'change',
      title: 'Change it live',
      summary: 'Call `set()` to change a text’s contents or `position` before the next `draw()`.',
      use: 'Scores, timers, chat and anything typed.',
      note: 'set() keeps the options you leave out. New letters are made ready once, when they first appear.',
      params: [n('speed', 37, 1, 200, 1)],
      live: 'index.html#typing',
      code: `const score = micro.text('0', { size: 120 });

function frame(time) {
  score.set(String(Math.floor(time * $speed)));
  // New options go on top of the ones it has.
  score.set(undefined, { x: 8 * Math.sin(time) });
  micro.draw(pass, matrix);
}`,
      demo: `<Text font={black} position={[0.4 * Math.sin(time), -0.6, 0]} style={{ fontSize: 5.4, color: gold }}>{String(Math.floor(time * $speed) % 10000)}</Text>
${said('laid out, made ready and drawn in one frame', -7)}`,
      covers: '',
    },
    {
      slug: 'letters',
      title: 'Letter by letter',
      summary: 'Use `measure()` to read glyph positions, then create separate text objects to animate letters.',
      use: 'Bouncing titles, letters that arrive, words on a wave.',
      note: 'measure() draws nothing. It gives twelve numbers for each letter, and the first is x.',
      params: [n('lift', 24, 0, 60, 1), n('speed', 4, 0, 10, 0.1)],
      live: 'index.html#kinetic',
      code: `const word = 'Nocturne';
const { glyphs } = micro.measure(word, { size: 60 });
const letters = [...word].map((one, i) =>
  micro.text(one, { size: 60, x: glyphs[i * 12] }),
);

function frame(time) {
  letters.forEach((letter, i) =>
    letter.set(undefined, {
      y: 60 + Math.sin(time * $speed - i * 0.7) * $lift,
    }),
  );
  micro.draw(pass, matrix);
}`,
      demo: `const word = three.createText({ font: black, text: 'Nocturne', style: { fontSize: 3 } });
word.position.set(0, -2.4, 0.4);
scene.add(word);
glyph.shape();
const [letters] = word.split();
scene.add(letters);
word.visible = false;
const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin: { x, y } }, i) => {
    const beat = Math.sin(time * $speed - i * 0.7);
    at.makeTranslation(x, y - (beat * $lift) / ${PX}, 0);
    letters.setMatrixAt(i, at);
  });
}`,
      covers: '',
    },
    {
      slug: 'one-draw',
      title: 'One draw',
      summary: 'Draw the current text and shapes together with a single call to `micro.draw()`.',
      use: 'Star fields, maps, score boards, thousands of small labels.',
      note: 'What you add is painted in the order you added it. There is no layer to set.',
      params: [n('count', 260, 20, 600, 10)],
      live: 'index.html#city',
      code: `const words = ['type', 'ink', 'serif', 'curve', 'slug'];

for (let i = 0; i < $count; i++)
  micro.text(words[i % 5], {
    x: (i * 97) % 260,
    y: (i * 61) % 170,
    size: 5 + ((i * 7) % 11),
    rotate: i % 6 === 0 ? -Math.PI / 2 : 0,
  });

micro.draw(pass, matrix);`,
      demo: `const words = ['type', 'ink', 'serif', 'curve', 'slug'];
<TextGroup>
  {Array.from({ length: $count }, (_, i) => (
    <Text key={i} font={i % 3 ? inter : black} position={[((i * 97) % 260) / ${PX}, -((i * 61) % 170) / ${PX}, 0]} rotation={[0, 0, i % 6 ? 0 : Math.PI / 2]} style={{ fontSize: (5 + ((i * 7) % 11)) / ${PX}, color: i % 5 ? (i % 2 ? white : silver) : gold }}>{words[i % 5]}</Text>
  ))}
</TextGroup>`,
      covers: '',
    },
    {
      slug: 'camera',
      title: 'Your camera',
      summary: 'Pass a projection matrix to `draw()` to place text and shapes in 2D or 3D.',
      use: 'Signs in a 3D world, tilted panels, a second view.',
      note: 'Call draw once for each matrix. A frame can hold as many as you like.',
      params: [n('planes', 6, 2, 9, 1), n('gap', 0.9, 0.2, 1.6)],
      live: 'index.html#tunnel',
      code: `micro.text('DEPTH', { size: 80, y: 40, color: [1, 1, 1, 0.3] });

function frame() {
  for (let plane = 0; plane < $planes; plane++)
    micro.draw(pass, viewOf(camera, { z: plane * $gap }));
}`,
      demo: `{Array.from({ length: $planes }, (_, i) => (
  <Text key={i} font={black} position={[0.2, -0.4, i * $gap]} style={{ fontSize: 3.9, color: i === $planes - 1 ? gold : silver, opacity: 0.14 + (0.86 * (i + 1)) / $planes }}>DEPTH</Text>
))}`,
      covers: '',
    },
    {
      slug: 'zoom',
      title: 'Endless zoom',
      summary: 'Micro evaluates font curves directly as text scales, with no baked glyph texture.',
      use: 'Maps, zooming interfaces, titles that fly at the camera.',
      note: 'There is no texture and no bake size. Each pixel is worked out from the letter’s curves.',
      params: [n('speed', 0.35, 0, 1.2)],
      live: 'index.html#zoom',
      code: `const rings = ['sharp', 'at', 'every', 'size'].map((one) => ({
  ring: micro.text(one, { size: 40 }),
  box: micro.measure(one, { size: 40 }),
}));

function frame(time) {
  rings.forEach(({ ring, box }, i) => {
    const scale = 4 ** (((i + time * $speed) % 4) - 2);
    ring.set(undefined, {
      scale,
      x: 140 - (box.width * scale) / 2,
      y: 90 - (box.height * scale) / 2,
    });
  });
  micro.draw(pass, matrix);
}`,
      demo: `const words = ['sharp', 'at', 'every', 'size'];
{words.map((one, i) => {
  const at = (i + time * $speed) % 4;
  return <Text key={i} ref={said} font={black} position={[7, -3.4, at]} scale={0.12 * 3.6 ** at} constraints={{ anchor: { x: 'center', y: 'middle' } }} style={{ fontSize: 1.5, color: i % 2 ? white : gold, opacity: Math.min(1, at * 2, Math.max(0, (3.6 - at) * 1.4)) }}>{one}</Text>;
})}`,
      covers: '',
    },
    {
      slug: 'pen',
      title: 'Pen',
      summary: 'Build a path with `move()` and `to()` to draw line segments and curves.',
      use: 'Ships, hearts, badges, anything you would rather not ship as a file.',
      note: 'to() counts its numbers: two are a line, four a curve with one handle, six a curve with two. Here y points up.',
      params: [n('scale', 1.4, 0.4, 2, 0.05)],
      live: 'index.html#forma',
      code: `import { move, path, to } from '@pmndrs/glyph/micro';

move(0, -40);
to(-70, 10, -30, 60, 0, 25);
to(30, 60, 70, 10, 0, -40);
const heart = path();

micro.shape(heart, {
  x: 140,
  y: 90,
  scale: $scale,
  color: [1, 0.07, 0.22, 1],
});`,
      demo: `const beat = 1 + 0.05 * Math.max(0, Math.sin(time * 5)) ** 6;
const size = $scale * beat;
<Shape path={path('M0 2C-3.5 -0.5 -1.5 -3 0 -1.25C1.5 -3 3.5 -0.5 0 2Z')} position={[7, -4.4, 0.2]} scale={size} fill={pink} />
<Shape path={path('M0 2L-3.5 -0.5M0 -1.25L-1.5 -3M0 -1.25L1.5 -3M0 2L3.5 -0.5')} position={[7, -4.4, 0.4]} scale={size} fill={null} stroke={silver} strokeWidth={0.04} castShadow={false} />
{[[0, 2], [-3.5, -0.5], [-1.5, -3], [0, -1.25], [1.5, -3], [3.5, -0.5]].map(([x, y], i) => (
  <Shape key={i} path={path((pen) => pen.rect(-0.12, -0.12, 0.24, 0.24))} position={[7 + x * size, -4.4 - y * size, 0.4]} fill={i % 3 ? silver : gold} castShadow={false} />
))}`,
      covers: '',
    },
    {
      slug: 'svg',
      title: 'SVG paths',
      summary: 'Use `svg()` to read SVG path data, then reuse the path for multiple shapes.',
      use: 'Icons and artwork from a drawing tool.',
      note: 'It reads path data and not whole files. A shape is made ready once, however many times it is shown.',
      params: [n('petals', 12, 3, 24, 1), n('speed', 0.2, -1, 1, 0.05)],
      live: 'index.html#flora',
      code: `import { svg } from '@pmndrs/glyph/micro';

const colors = [[1, 0.5, 0.06, 1], [1, 0.07, 0.22, 1]];
const petal = svg('M0 0C16-22 14-54 0-72C-14-54-16-22 0 0Z');
const flower = Array.from({ length: $petals }, (_, i) =>
  micro.shape(petal, { x: 140, y: 90, color: colors[i % 2] }),
);

function frame(time) {
  flower.forEach((one, i) =>
    one.set(undefined, {
      rotate: (i / $petals) * Math.PI * 2 + time * $speed,
    }),
  );
  micro.draw(pass, matrix);
}`,
      demo: `const petal = path('M0 0C0.8 -1.1 0.7 -2.7 0 -3.6C-0.7 -2.7 -0.8 -1.1 0 0Z');
{Array.from({ length: $petals }, (_, i) => (
  <Shape key={i} path={petal} position={[7, -4.2, 0.1 + (i % 2) * 0.35]} rotation={[0, 0, -((i / $petals) * Math.PI * 2 + time * $speed)]} fill={i % 2 ? gold : pink} fillOpacity={0.88} />
))}
<Shape path={path((pen) => pen.ellipse(0, 0, 0.7))} position={[7, -4.2, 0.7]} fill={white} />`,
      covers: '',
    },
    {
      slug: 'stroke',
      title: 'Strokes',
      summary: 'Use `stroke()` to turn a polyline into a filled shape of a specified width.',
      use: 'Charts, trails, routes and lasers.',
      note: 'Straight pieces with bevelled corners and flat ends. For dashes or round caps, use Glyph’s own shapes.',
      params: [n('width', 7, 1, 24, 0.5)],
      live: 'index.html#usine',
      code: `import { stroke } from '@pmndrs/glyph/micro';

const sales = [0, 12, 40, 58, 80, 34, 120, 92, 160, 70, 200, 128, 260, 150];

micro.shape(stroke(sales, $width), {
  x: 10,
  y: 170,
  color: [1, 0.5, 0.06, 1],
});`,
      demo: `const sales = [[0, 12], [40, 58], [80, 34], [120, 92], [160, 70], [200, 128], [260, 150]];
{[0, 40, 80, 120, 160].map((y) => (
  <Shape key={y} path={path('M0 0H13.6')} position={[0, -8.5 + y / ${PX}, 0]} fill={null} stroke={silver} strokeOpacity={0.4} strokeWidth={0.04} castShadow={false} />
))}
<Shape path={path((pen) => sales.forEach(([x, y], i) => (i ? pen.lineTo(x / ${PX}, -y / ${PX}) : pen.moveTo(x / ${PX}, -y / ${PX}))))} position={[0.5, -8.5, 0.5]} fill={null} stroke={gold} strokeWidth={$width / ${PX}} strokeJoin="bevel" strokeEnd={Math.min(1, (time % 6) / 1.6)} />`,
      covers: '',
    },
    {
      slug: 'text-mode',
      title: 'Text mode',
      summary: 'Use one multiline text object with a monospaced font to update a character grid.',
      use: 'Terminals, roguelikes, ASCII art that moves.',
      note: 'Use a monospaced font. One text with line breaks is less work than one text for each row.',
      params: [n('speed', 1.5, 0, 5, 0.1)],
      live: 'index.html#ascii',
      code: `const ink = ' .:-=+*#%@';
const screen = micro.text('', { size: 13, lineHeight: 1 });

function frame(time) {
  const t = time * $speed;
  screen.set(
    Array.from({ length: 13 }, (_, y) =>
      Array.from({ length: 36 }, (_, x) => {
        const wave =
          Math.sin(x / 4 + t) + Math.sin(y / 2 - t) + Math.sin((x + y) / 5);
        return ink[Math.floor((wave + 3) * 1.66)];
      }).join(''),
    ).join('\\n'),
  );
  micro.draw(pass, matrix);
}`,
      demo: `const ink = '.:-=+*#%@@';
const t = Math.floor(time * 12) / 12 * $speed;
<Text font={mono} position={[0, 0, 0]} style={{ fontSize: 0.65, lineHeight: 1, color: lime }}>{Array.from({ length: 13 }, (_, y) => Array.from({ length: 36 }, (_, x) => ink[Math.floor((Math.sin(x / 4 + t) + Math.sin(y / 2 - t) + Math.sin((x + y) / 5) + 3) * 1.66)]).join('')).join('\\n')}</Text>`,
      covers: '',
    },
    {
      slug: 'font',
      title: 'A small font',
      summary: 'Run `glyph bake --micro` to subset a font and write a TTF for Glyph micro.',
      use: 'Every project with micro. Any TTF works as it is, and this makes it smaller.',
      note: 'It takes TTF, OTF, WOFF and WOFF2, and writes a plain TTF that a style sheet can use too.',
      params: [],
      code: `# Five western languages, kerning kept
npx glyph bake --input Inter.ttf \\
  --micro --output inter.efigs.ttf

# Only what the game says
npx glyph bake --input Inter.ttf \\
  --micro --text "SCORE 0123456789" \\
  --output score.ttf`,
      demo: `const grow = Math.min(1, (time % 7) / 0.9);
<Text font={mono} position={[0, 0, 0]} style={{ fontSize: 0.95, color: silver }}>Inter.ttf</Text>
<Shape path={path('M0 0H13.6V1.3H0Z')} position={[0, -1.5, 0]} fill={silver} fillOpacity={0.55} />
<Text font={mono} position={[0, -4.1, 0]} style={{ fontSize: 0.95, color: gold }}>inter.efigs.ttf</Text>
<Shape path={path((pen) => pen.rect(0, 0, 0.976 + (1 - grow) * 12.624, 1.3))} position={[0, -5.6, 0.3]} fill={gold} />
<Text font={black} position={[2, -5.2, 0]} style={{ fontSize: 1.9, color: white, opacity: grow }}>29,544</Text>`,
      covers: '',
    },
    {
      slug: 'first-frame',
      title: 'The first frame',
      summary: 'Micro prepares glyph curves the first time it draws them and reuses the prepared data on later draws.',
      use: 'Knowing what micro does for you, and when.',
      note: 'Many new letters at once make that one frame longer. Draw them early if it matters.',
      params: [],
      code: `// Nothing is baked ahead and there is no worker.
const micro = await createMicro({ device, format, font });

micro.text('gag', { size: 96 });

// Reads g and a from the font, sorts their curves
// into 8 rows and 8 columns, then draws all three.
micro.draw(pass, matrix);`,
      demo: `const beat = Math.floor(time * 5) % 16;
const lines = path((pen) => {
  Array.from({ length: 9 }, (_, i) => pen.moveTo(0, i).lineTo(8, i).moveTo(i, 0).lineTo(i, 8));
});
<Text font={serif} position={[7, 1.6, 0]} constraints={{ anchor: { x: 'center' } }} style={{ fontSize: 9, color: gold }}>g</Text>
<Shape path={lines} position={[3, -0.4, 0.3]} fill={null} stroke={silver} strokeWidth={0.05} strokeOpacity={0.6} castShadow={false} />
<Shape path={path((pen) => pen.rect(beat < 8 ? 0 : beat - 8, beat < 8 ? beat : 0, beat < 8 ? 8 : 1, beat < 8 ? 1 : 8))} position={[3, -0.4, 0.35]} fill={cyan} fillOpacity={0.3} castShadow={false} />`,
      covers: '',
    },
    {
      slug: 'rocks',
      title: 'A whole game',
      summary: 'Rocks uses Glyph micro for its score and vector shapes. The game and font fit in a 13,305-byte ZIP.',
      use: 'Seeing what is left over when the text engine is this small.',
      note: 'The js13k contest allows 13,312 bytes. Play it from the link.',
      params: [n('rocks', 9, 3, 16, 1)],
      live: 'rocks/game.html',
      code: `outline();
const rock = path();
const rocks = Array.from({ length: $rocks }, () =>
  micro.shape(rock, { scale: 0.6 + Math.random() }),
);
const score = micro.text('0', { size: 32, x: 12, y: 8 });

function frame(time) {
  rocks.forEach((one, i) => one.set(undefined, fly(i, time)));
  score.set(String(points));
  micro.draw(pass, matrix);
}`,
      demo: `const rock = path((pen) => pen.polygon(Array.from({ length: 11 }, (_, i) => {
  const far = 0.72 + 0.28 * Math.sin(i * 2.7);
  return [Math.cos((i / 11) * Math.PI * 2) * far, Math.sin((i / 11) * Math.PI * 2) * far];
}).flat()));
const turn = Math.sin(time * 0.7) * 1.2;
{Array.from({ length: $rocks }, (_, i) => {
  const x = (i * 3.7 + time * (0.35 + (i % 4) * 0.2)) % 14;
  const y = (i * 3.1 + time * (0.2 + (i % 3) * 0.17)) % 7.4;
  return <Shape key={i} path={rock} position={[x, -1.4 - y, 0.4]} rotation={[0, 0, time * (0.4 + (i % 3) * 0.3)]} scale={0.45 + (i % 4) * 0.24} fill={silver} fillOpacity={0.2} stroke={silver} strokeWidth={0.09} />;
})}
<Shape path={path('M0 -0.95L0.65 0.75L0 0.4L-0.65 0.75Z')} position={[7, -5, 0.6]} rotation={[0, 0, turn]} fill={gold} />
{[0, 1, 2].map((i) => {
  const far = 1.2 + ((time * 7 + i * 2) % 6);
  return <Shape key={i} path={path((pen) => pen.ellipse(0, 0, 0.12))} position={[7 - Math.sin(turn) * far, -5 + Math.cos(turn) * far, 0.6]} fill={lime} />;
})}
<Text font={black} position={[0, 0.5, 0]} style={{ fontSize: 1.5, color: white }}>{String(Math.floor(time * 3) * 20 % 9000)}</Text>`,
      covers: '',
    },
    {
      slug: 'or-glyph',
      title: 'micro or Glyph',
      summary:
        'Use micro for small WebGPU projects. Use Glyph for complex scripts, text editing, or renderer integrations.',
      use: 'Choosing before you start.',
      note: 'micro needs WebGPU and has no WebGL fallback, no selection, no ligatures and no right-to-left text.',
      params: [],
      code: `// WebGPU, five western languages, 4,831 bytes
import { createMicro } from '@pmndrs/glyph/micro';

// Every script, WebGL 2 as well, shadows, editing,
// Three.js, React, Vue and PixiJS
import { glyph } from '@pmndrs/glyph';`,
      demo: `<Text font={black} position={[0, -0.6, 0]} style={{ fontSize: 2.2, color: gold }}>micro</Text>
<Text font={inter} position={[0, -3.6, 0]} style={{ fontSize: 0.8, lineHeight: 1.5, color: silver }}>{'WebGPU\\nWestern text\\nShapes\\nYour own pass'}</Text>
<Shape path={path('M0 0V8.4')} position={[7.1, 0, 0]} fill={null} stroke={gold} strokeWidth={0.06} />
<Text font={black} position={[7.8, -0.6, 0]} style={{ fontSize: 2.2, color: white }}>glyph</Text>
<Text font={inter} position={[7.8, -3.6, 0]} style={{ fontSize: 0.8, lineHeight: 1.5, color: silver }}>{'WebGL 2 as well\\nEvery script\\nShadows, editing\\nThree, React, Vue'}</Text>`,
      covers: '',
    },
  ],
};
