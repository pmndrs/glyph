import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { STOPS } from '../src/islands/index.js';
import { fullOf } from '../src/full.js';
import type { Framework, Sample } from './samples.mjs';

// tsx scripts/check-samples.mts   Type-checks every sample against the packages it is written for.
// The files it writes stay in packages/glyph/tests/.samples, where the packages resolve; git ignores them.
const wt = fileURLToPath(new URL('../../..', import.meta.url));
const samples = JSON.parse(readFileSync(new URL('../src/samples.json', import.meta.url), 'utf8')) as Record<
  string,
  Partial<Record<Framework, Sample>>
>;
const out = `${wt}packages/glyph/tests/.samples`;
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/.gitignore`, '*\n');

const all = ['three', 'react', 'vue', 'typegpu', 'pixi', 'pixi-react'] as const satisfies readonly Framework[];
const DRAWN: Partial<Record<Framework, string>> = {
  react: "import('@pmndrs/glyph/three').Text<any>",
  'pixi-react': "import('@pmndrs/glyph/pixi3d').Pixi3DText",
};
/** The types a reader's JavaScript goes without. */
const typed = (code: string, framework: Framework): string =>
  code
    .replaceAll(/\b(useRef|useState|shallowRef)\(null\)/gu, '$1<any>(null)')
    .replaceAll(/function Marks\(\{ (\w+) \}\)/gu, `function Marks({ $1 }: { $1: ${DRAWN[framework]} })`)
    .replaceAll(/(Array\.from\(\{\s*length: [\w.]+,?\s*\}\))\.reduce/gu, '($1 as any[]).reduce')
    .replaceAll(/(% road\.length,?\s*\))/gu, '$1!')
    .replaceAll('function around(x, y)', 'function around(x, y): any')
    .replaceAll(/Array\.from\((\s*(?:marks\.)?(?:g\.|word\.))/gu, 'Array.from<any>($1')
    .replaceAll('[at.x, -at.y', '[at!.x, -at!.y')
    .replaceAll('vertices: ring', 'vertices: ring as any')
    .replaceAll('-srgb`;', '-srgb` as GPUTextureFormat;');

const config = (framework: Framework, files: readonly string[]): string =>
  JSON.stringify({
    extends: '../../../../../tsconfig.base.json',
    compilerOptions: {
      composite: false,
      customConditions: ['source'],
      declaration: false,
      declarationMap: false,
      exactOptionalPropertyTypes: false,
      isolatedDeclarations: false,
      jsx: framework === 'vue' ? 'preserve' : 'react-jsx',
      ...(framework === 'vue' ? { jsxImportSource: 'vue' } : {}),
      paths: { 'react-dom/client': [`${wt}apps/docs/node_modules/@types/react-dom/client.d.ts`] },
      lib: ['DOM', 'DOM.Iterable', 'ES2025'],
      noEmit: true,
      // The samples are JavaScript a reader pastes, so what they leave out about types is not a mistake.
      noImplicitAny: false,
      noUncheckedIndexedAccess: false,
      noUnusedLocals: false,
      noUnusedParameters: false,
      skipLibCheck: true,
      types: ['@webgpu/types'],
    },
    ...(framework === 'vue' ? { include: ['.'], vueCompilerOptions: { strictTemplates: true } } : { files }),
  });

for (const framework of all) {
  const folder = `${out}/${framework}`;
  mkdirSync(folder, { recursive: true });
  const files: string[] = [];
  if (framework === 'pixi-react') {
    writeFileSync(
      `${folder}/shape.tsx`,
      readFileSync(new URL('../samples/setup/shape.pixi-react.txt', import.meta.url), 'utf8'),
    );
    files.push('shape.tsx');
  }
  for (const [id, made] of Object.entries(samples)) {
    let code = made[framework]?.code;
    if (code === undefined) continue;
    for (const { name, value } of STOPS.get(id)!.exhibit.params)
      code = code.replaceAll(new RegExp(`\\$${name}\\b`, 'gu'), String(value));
    const name = `${id.replace('/', '-')}.${framework === 'vue' ? 'vue' : 'tsx'}`;
    files.push(name);
    const full = typed(fullOf(code, framework), framework);
    writeFileSync(
      `${folder}/${name}`,
      framework === 'vue' ? full.replaceAll(/<script( setup)?>/gu, '<script$1 lang="ts">') : `${full}export {};\n`,
    );
  }
  writeFileSync(`${folder}/tsconfig.json`, config(framework, files));
}

const run = (framework: Framework): Promise<string> =>
  new Promise((done) => {
    const [tool, given] =
      framework === 'vue'
        ? [`${wt}apps/tres-hello-world/node_modules/.bin/vue-tsgo`, ['--noEmit', '--project']]
        : [`${wt}packages/glyph/node_modules/.bin/tsc`, ['-p']];
    execFile(
      tool,
      [...given, `${out}/${framework}/tsconfig.json`],
      { cwd: `${wt}packages/glyph`, maxBuffer: 1e8 },
      (error, stdout, stderr) => done(error === null ? '' : `${stdout}${stderr}`),
    );
  });
const said = await Promise.all(all.map(async (framework) => [framework, await run(framework)] as const));
let bad = 0;
for (const [framework, text] of said) {
  // The options that let samples be plain JavaScript do not suit the library's own source, which has its own check.
  const lines = text.split('\n').filter((line) => /\.samples.*error/u.test(line));
  bad += lines.length;
  const count = Object.values(samples).filter((one) => one[framework]?.code !== undefined).length;
  console.log(`${framework}: ${count} samples, ${lines.length} errors`);
  for (const line of lines.slice(0, Number(process.env['SHOW'] ?? 12)))
    console.log('   ', line.replace(/^.*\.samples\//u, '').slice(0, 280));
}
process.exitCode = bad > 0 ? 1 : 0;
