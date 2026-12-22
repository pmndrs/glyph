/** What some of micro's samples leave to the reader, so that the file they are given runs. */
const LEFT: readonly (readonly [RegExp, string])[] = [
  [
    /\bviewOf\(/u,
    `// A view from straight above, ten units up: what is nearer is drawn larger.
const camera = { height: 10 };
function viewOf({ height }, { z }) {
  const w = 1 - z / height;
  return new Float32Array([2 / WIDTH, 0, 0, 0, 0, -2 / HEIGHT, 0, 0, 0, 0, 0, 0, -1, 1, w / 2, w]);
}`,
  ],
  [
    /\bfly\(/u,
    `const points = 0;
function outline() {
  for (let i = 0; i <= 11; i++) {
    const far = 14 + 5 * Math.sin((i % 11) * 2.7);
    const turn = (i / 11) * Math.PI * 2;
    (i ? to : move)(Math.cos(turn) * far, Math.sin(turn) * far);
  }
}
const fly = (i, time) => ({
  x: (i * 74 + time * (7 + (i % 4) * 4)) % WIDTH,
  y: (i * 62 + time * (4 + (i % 3) * 3)) % HEIGHT,
  rotate: time * (0.4 + (i % 3) * 0.3),
});`,
  ],
];
const BUILDERS = ['close', 'move', 'path', 'stroke', 'svg', 'to'];

/** A sample for micro as a file that runs: the device, the canvas and the frame loop, which are the reader's own. */
export function microFile(code: string): string {
  const body = code
    .replaceAll(/^import .*\n+/gmu, '')
    .replace(/^\/\/ Nothing is baked.*\n/mu, '')
    .replace(/^const micro = await createMicro\([\s\S]*?\);\n+/mu, '');
  const moves = /\bfunction frame\(/u.test(body);
  // A sample that stands still draws in the loop below instead.
  const kept = moves ? body : body.replace(/(?:^\/\/.*\n)*^micro\.draw\(pass, matrix\);\n?/mu, '');
  const left = LEFT.filter(([names]) => names.test(body)).map(([, text]) => text);
  const all = [...left, kept].join('\n\n').trim();
  const names = BUILDERS.filter((name) => new RegExp(`(?<![.\\w])${name}(?:\\(| : |\\)\\()`, 'u').test(all));
  return `import { ${['createMicro', ...names].join(', ')} } from '@pmndrs/glyph/micro';

// Needs a <canvas> on the page and a font at this address.
const FONT = '/fonts/inter.efigs.ttf';
const [WIDTH, HEIGHT] = [280, 180];

const adapter = await navigator.gpu.requestAdapter();
const device = await adapter.requestDevice();
const format = navigator.gpu.getPreferredCanvasFormat();
const canvas = document.querySelector('canvas');
canvas.style.width = \`\${WIDTH}px\`;
canvas.style.height = \`\${HEIGHT}px\`;
canvas.width = WIDTH * devicePixelRatio;
canvas.height = HEIGHT * devicePixelRatio;
const context = canvas.getContext('webgpu');
context.configure({ device, format });

const micro = await createMicro({ device, format, font: FONT });
// From pixels, with y down, to clip space.
const matrix = new Float32Array([2 / WIDTH, 0, 0, 0, 0, -2 / HEIGHT, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1]);
let pass;

${all}

requestAnimationFrame(function loop(now) {
  const encoder = device.createCommandEncoder();
  const view = context.getCurrentTexture().createView();
  pass = encoder.beginRenderPass({
    colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
  });
  ${moves ? 'frame(now / 1000);' : 'micro.draw(pass, matrix);'}
  pass.end();
  device.queue.submit([encoder.finish()]);
  requestAnimationFrame(loop);
});
`;
}
