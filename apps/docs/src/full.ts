import type { Framework } from './world.js';

/**
 * A sample as a file that runs: its imports, the fonts and colours it names, and what puts it on a page. The board shows
 * the lines that matter and a reader or an agent is given this.
 */

/** Which module a name is from. One that starts with `=` is not one of Glyph's. */
const EVERYWHERE: Readonly<Record<string, string>> = {
  path: 'shape',
  parseSvg: 'shape',
  glyph: '',
  slug: '',
  msdf: '',
  bitmap: '',
  txt: '',
  span: '',
  TextStyle: '',
  ParagraphLayout: '',
  createFontStack: '',
  glyphFlags: '',
  fingerprint: '',
  GlyphInputError: '',
};
/** Names a material is written with. Some are ordinary words, so they are looked for only where there is one. */
const NODES = `abs color cos dFdx dFdy distance float floor fract length max min mix mx_noise_float normalize
positionLocal select sin smoothstep step time vec2 vec3`.split(/\s/u);
const TSL = Object.fromEntries(NODES.map((name) => [name, '=three/tsl']));
const SPLIT = { Matrix4: '=three/webgpu', Object3D: '=three/webgpu' };
const FROM: Readonly<Record<Framework, Readonly<Record<string, string>>>> = {
  three: {
    ThreeConfig: 'three',
    defineThreeConfig: 'three',
    defineTextMaterial: 'three',
    Shape: 'three/shape',
    ShapeGroup: 'three/shape',
    Svg: 'three/shape',
    defineShapeMaterial: 'three/shape',
    DirectionalLight: '=three/webgpu',
    Group: '=three/webgpu',
    ...SPLIT,
    PerspectiveCamera: '=three/webgpu',
    Raycaster: '=three/webgpu',
    Scene: '=three/webgpu',
    Vector2: '=three/webgpu',
    WebGPURenderer: '=three/webgpu',
  },
  react: {
    GlyphProvider: 'react',
    ThreeConfig: 'three',
    defineThreeConfig: 'three',
    defineTextMaterial: 'three',
    defineShapeMaterial: 'three/shape',
    ...SPLIT,
    Text: 'react',
    TextGroup: 'react',
    Shape: 'react/shape',
    ShapeGroup: 'react/shape',
    Svg: 'react/shape',
    Canvas: '=@react-three/fiber',
    useFrame: '=@react-three/fiber',
    useRef: '=react',
    useState: '=react',
    createRoot: '=react-dom/client',
  },
  vue: {
    defineTextMaterial: 'three',
    defineShapeMaterial: 'three/shape',
    ...SPLIT,
    Text: 'vue',
    TextGroup: 'vue',
    Shape: 'vue/shape',
    ShapeGroup: 'vue/shape',
    Svg: 'vue/shape',
    useLoop: '=@tresjs/core',
    useTres: '=@tresjs/core',
    computed: '=vue',
    shallowRef: '=vue',
    useTemplateRef: '=vue',
  },
  typegpu: {
    defineTypeGpuConfig: 'typegpu',
    createTypeGpuShapes: 'typegpu/shape',
    tgpu: '=typegpu',
  },
  pixi: {
    Pixi3DConfig: 'pixi3d',
    Pixi3DShape: 'pixi3d/shape',
    Pixi3DSvg: 'pixi3d/shape',
    Container3D: '=@pixi/3d',
    View3D: '=@pixi/3d',
    Application: '=pixi.js',
  },
  'pixi-react': {
    Text: 'pixi3d/react',
    Shape: '=./shape',
    Svg: '=./shape',
    View3D: '=@pixi/3d',
    Application: '=@pixi/react',
    extend: '=@pixi/react',
    useTick: '=@pixi/react',
    useRef: '=react',
    useState: '=react',
    createRoot: '=react-dom/client',
  },
};
export function importsOf(code: string, framework: Framework): string {
  const from = new Map<string, string[]>();
  const bare = code.replaceAll(/'(?:[^'\\]|\\.)*'/gu, "''");
  const shaded = /\bdefine(?:Text|Shape)Material\b/u.test(bare) ? TSL : {};
  for (const [name, entry] of Object.entries({ ...EVERYWHERE, ...shaded, ...FROM[framework] })) {
    if (!new RegExp(`(?<![.\\w/-])${name}(?![\\w-]*:)\\b(?!=)`, 'u').test(bare)) continue;
    const source = entry.startsWith('=') ? entry.slice(1) : `@pmndrs/glyph${entry === '' ? '' : `/${entry}`}`;
    from.set(source, [...(from.get(source) ?? []), name]);
  }
  return [...from]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([source, names]) => `import { ${names.join(', ')} } from '${source}';`)
    .join('\n');
}

const FONTS: Readonly<Record<string, string>> = {
  serif: 'slug',
  inter: 'slug',
  black: 'slug',
  arabic: 'slug',
  code: 'msdf',
  mono: 'slug',
  icons: 'slug',
  japanese: 'slug',
  hebrew: 'slug',
  devanagari: 'slug',
  thai: 'slug',
  korean: 'slug',
  chinese: 'slug',
  pixels: 'bitmap({ strikes: [16, 24, 32] })',
};
const VALUES: Readonly<Record<string, string>> = {
  gold: "'#e8b64c'",
  silver: "'#d5dadf'",
  white: "'#ffffff'",
  pink: "'#ff4d82'",
  lime: "'#caf543'",
  story: "'A city is a page somebody walks through. Streets are lines, blocks are words.'",
  copy: "'The river turns where the rock is, and the words turn with it. '.repeat(8)",
  dot: 'path((pen) => pen.ellipse(0, 0, 0.22))',
  ring: 'path((pen) => pen.ellipse(7, 4.4, 4.2))',
};
const ATTEMPT = `function attempt(call) {
  try {
    call();
  } catch (error) {
    if (!(error instanceof GlyphInputError)) throw error;
    return error.message;
  }
}`;

/** Whether code reads a name it does not make itself. */
function reads(code: string, name: string): boolean {
  if (new RegExp(`\\b(?:const|let|function) ${name}\\b`, 'u').test(code)) return false;
  // What stands in quotes is words, but in a Vue template it is code.
  const bare = code.replaceAll(/'(?:[^'\\\n]|\\.)*'/gu, "''");
  // As a key in an object it is only a word, but in `a ? gold : silver` it is read.
  return new RegExp(`(?<![.\\w<#/-])${name}\\b(?!=)(?!(?<=[{,]\\s*${name})\\s*:)`, 'u').test(bare);
}
/** The fonts, colours and words a sample names. */
function named(code: string): string {
  const fonts = Object.keys(FONTS).filter((name) => reads(code, name));
  const values = Object.keys(VALUES).filter((name) => reads(code, name));
  return [
    'await glyph.init();',
    ...fonts.map((name) => `const ${name} = glyph.fontFace('/fonts/${name}.font.glb', { format: ${FONTS[name]} });`),
    ...(fonts.length > 0 ? [`await Promise.all([${fonts.join(', ')}].map((font) => font.load()));`] : []),
    ...(values.length > 0 ? ['', ...values.map((name) => `const ${name} = ${VALUES[name]};`)] : []),
    ...(reads(code, 'attempt') ? ['', ATTEMPT] : []),
  ].join('\n');
}

/** Whether a material here asks which letter it draws, which a handle has to be told to keep. */
const asks = (code: string): boolean => /\bglyph(?:Index|Origin)\b/u.test(code);
const moves = (code: string): boolean => /\bfunction frame\(/u.test(code);
const HOSTS: Readonly<Record<Framework, (code: string) => readonly [before: string, after: string]>> = {
  three: (code) => [
    `const renderer = new WebGPURenderer({ antialias: true });
await renderer.init();
renderer.setSize(innerWidth, innerHeight);${code.includes('castShadow') ? '\nrenderer.shadowMap.enabled = true;' : ''}
document.body.append(renderer.domElement);

const scene = new Scene();
const camera = new PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 100);
camera.position.set(7, -4.5, 20);
const three = glyph.handle('example', ${asks(code) ? 'defineThreeConfig({ glyphInfo: true })' : 'ThreeConfig'});`,
    `renderer.setAnimationLoop((${moves(code) ? 'ms' : ''}) => {${moves(code) ? '\n  frame(ms / 1000);' : ''}
  glyph.shape();
  renderer.render(scene, camera);
});${
      code.includes('function onPointerMove')
        ? `

// Where the pointer meets the plane of the text, with y down as in the layout.
const ray = new Raycaster();
renderer.domElement.addEventListener('pointermove', (event) => {
  const x = (event.clientX / innerWidth) * 2 - 1;
  const y = 1 - (event.clientY / innerHeight) * 2;
  ray.setFromCamera(new Vector2(x, y), camera);
  const { origin, direction } = ray.ray;
  const far = -origin.z / direction.z;
  onPointerMove({
    x: origin.x + direction.x * far,
    y: -(origin.y + direction.y * far),
  });
});`
        : ''
    }`,
  ],
  react: (code) => [
    asks(code) ? "const handle = glyph.handle('example', defineThreeConfig({ glyphInfo: true }));" : '',
    `const root = document.body.appendChild(document.createElement('div'));
root.style.height = '100vh';
createRoot(root).render(
  <Canvas camera={{ position: [7, -4.5, 20], fov: 40 }}${code.includes('castShadow') ? ' renderer={{ shadows: true }}' : ''}>
    ${asks(code) ? '<GlyphProvider handle={handle}><Example /></GlyphProvider>' : '<Example />'}${
      code.includes('castShadow')
        ? `
    <mesh receiveShadow position={[0, -2, -0.2]}>
      <planeGeometry args={[30, 20]} />
      <meshStandardMaterial color="#777777" />
    </mesh>`
        : ''
    }
  </Canvas>,
);`,
  ],
  vue: () => ['', ''],
  typegpu: (code) => [
    `const canvas = document.body.appendChild(document.createElement('canvas'));
canvas.width = innerWidth * devicePixelRatio;
canvas.height = innerHeight * devicePixelRatio;
canvas.style.width = '100vw';

const root = await tgpu.init();
// Colours are written linear, and a view of the canvas encodes them.
const format = \`\${navigator.gpu.getPreferredCanvasFormat()}-srgb\`;
const context = root.configureContext({ canvas, alphaMode: 'premultiplied', viewFormats: [format] });
${[
  ...(/\bsurface\b/u.test(code)
    ? ["const surface = glyph.handle('example', defineTypeGpuConfig({ root, format }));"]
    : []),
  ...(/\bshapes\b/u.test(code) ? ['const shapes = createTypeGpuShapes({ root, format });'] : []),
].join('\n')}
// The page is 16 units wide, whatever the screen.
const sheet = { width: 16, height: (16 * canvas.height) / canvas.width };`,
    `function draw(${moves(code) ? 'ms' : ''}) {${moves(code) ? '\n  frame(ms / 1000);' : ''}
  glyph.shape();
  const encoder = root.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: context.getCurrentTexture().createView({ format }), clearValue: [0.01, 0.01, 0.01, 1] }],
  });
${[
  ...(/\bshapes\b/u.test(code) ? ['  shapes.draw(pass, sheet);'] : []),
  ...(/\bsurface\b/u.test(code) ? ['  surface.draw(pass, sheet);'] : []),
].join('\n')}
  pass.end();
  encoder.submit();
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);${
      code.includes('function onPointerMove')
        ? `

canvas.addEventListener('pointermove', (event) => {
  const scale = sheet.width / innerWidth;
  onPointerMove({ x: event.clientX * scale, y: event.clientY * scale });
});`
        : ''
    }`,
  ],
  pixi: (code) => [
    `const app = new Application();
await app.init({ resizeTo: window, preference: 'webgpu', antialias: true });
document.body.append(app.canvas);

const view = new View3D({ autoResize: true });
app.stage.addChild(view);
view.camera.usePerspective(40, 0.1, 100);
view.camera.position.set(7, -4.5, 20);
const pixi3d = glyph.handle('example', Pixi3DConfig);`,
    moves(code) ? 'app.ticker.add(({ lastTime }) => frame(lastTime / 1000));' : '',
  ],
  'pixi-react': () => [
    'extend({ View3D });',
    `function look(view) {
  view?.camera.usePerspective(40, 0.1, 100);
  view?.camera.position.set(7, -4.5, 20);
}
const root = document.body.appendChild(document.createElement('div'));
createRoot(root).render(
  <Application resizeTo={window} preference="webgpu" antialias>
    <pixiView3D ref={look} autoResize>
      <Example />
    </pixiView3D>
  </Application>,
);`,
  ],
};

export function fullOf(code: string, framework: Framework): string {
  if (framework === 'vue') {
    const own = /<script setup>\n([\s\S]*?)<\/script>\n+/u.exec(code);
    const template = own === null ? code : code.replace(own[0], '');
    const names = named(code);
    // The component's own names and the fonts have to load once, so they are the module's and not the instance's.
    return `<!-- Example.vue: put <Example /> in a <TresCanvas> that has a WebGPURenderer. -->${asks(code) ? '\n<!-- The material needs a <GlyphProvider> whose handle has glyphInfo on. -->' : ''}
<script>
${importsOf(`${names}\n${code}`, framework)}

${names}
</script>

<script setup>
${own?.[1] ?? ''}</script>

${template}
`;
  }
  const [before, after] = HOSTS[framework](code);
  const parts = [named(code), before, code, after].filter((part) => part !== '');
  const body = parts.join('\n\n');
  return `${importsOf(body, framework)}\n\n${body}\n`;
}
