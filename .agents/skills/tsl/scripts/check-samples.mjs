#!/usr/bin/env node
// Maintenance check for this skill: extract every ```ts block from SKILL.md and
// references/*.md and typecheck it against the three, @types/three and
// typescript installed in a project.
//
//   node check-samples.mjs --dir projectDir [--keep]
//
// A block whose first line is "// three >= 0.N" is skipped when the installed
// three is older. Exit code 1 when a block fails. Files are written to
// <projectDir>/.tsl-skill-samples and removed afterwards unless --keep is given.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const dirIndex = argv.indexOf('--dir');
if (dirIndex < 0 || !argv[dirIndex + 1]) {
  console.error('usage: check-samples.mjs --dir projectDir [--keep]');
  process.exit(2);
}
const projectDir = resolve(argv[dirIndex + 1]);
const keep = argv.includes('--keep');
const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const threeManifest = join(projectDir, 'node_modules', 'three', 'package.json');
const tsc = join(projectDir, 'node_modules', '.bin', 'tsc');
if (!existsSync(threeManifest) || !existsSync(tsc)) {
  console.error(`${projectDir} needs three, @types/three and typescript installed`);
  process.exit(2);
}
const version = JSON.parse(readFileSync(threeManifest, 'utf8')).version;
const minor = Number(version.split('.')[1]);

const documents = ['SKILL.md', ...readdirSync(join(skillDir, 'references')).map((name) => join('references', name))];
const outDir = join(projectDir, '.tsl-skill-samples');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const origin = new Map();
let skipped = 0;
for (const document of documents.filter((name) => name.endsWith('.md'))) {
  const text = readFileSync(join(skillDir, document), 'utf8');
  let index = 0;
  for (const match of text.matchAll(/```ts\n([\s\S]*?)```/g)) {
    index++;
    const line = text.slice(0, match.index).split('\n').length + 1;
    const required = /^\/\/ three >= 0\.(\d+)/.exec(match[1]);
    if (required && minor < Number(required[1])) {
      skipped++;
      console.log(`skip  ${document}:${line} (needs 0.${required[1]})`);
      continue;
    }
    const name = `${document.replace(/[^\w]+/g, '-')}-${index}.ts`;
    origin.set(name, `${document}:${line}`);
    writeFileSync(join(outDir, name), match[1]);
  }
}

writeFileSync(
  join(outDir, 'tsconfig.json'),
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ES2022', 'DOM'],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      verbatimModuleSyntax: true,
      types: [],
    },
    include: ['*.ts'],
  }),
);

let output = '';
let failed = false;
try {
  execFileSync(tsc, ['-p', outDir, '--pretty', 'false'], { cwd: projectDir, encoding: 'utf8', stdio: 'pipe' });
} catch (error) {
  failed = true;
  output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
}
// Report errors at the markdown line of the block they belong to.
for (const line of output.split('\n').filter(Boolean)) {
  const match = /([\w-]+\.ts)\((\d+),\d+\): (.*)/.exec(line);
  if (match && origin.has(match[1])) {
    const [document, start] = origin.get(match[1]).split(':');
    console.log(`FAIL  ${document}:${Number(start) + Number(match[2]) - 1}  ${match[3]}`);
  } else console.log(line);
}
if (!keep) rmSync(outDir, { recursive: true, force: true });
console.log(`three ${version}: ${origin.size} blocks checked, ${skipped} skipped, ${failed ? 'FAILED' : 'all pass'}`);
process.exit(failed ? 1 : 0);
