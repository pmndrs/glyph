#!/usr/bin/env node
// Report the three and @types/three versions a project actually resolves,
// the ranges it declares, and mismatches that make TSL advice unreliable.
//
//   node three-versions.mjs [projectDir]
//
// Exit code 1 when three is missing or a mismatch is found.

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const projectDir = resolve(process.argv[2] ?? '.');
const problems = [];

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// `require.resolve('pkg/package.json')` fails when the exports map hides it,
// so walk node_modules directories upward instead.
function findPackage(name) {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(file)) return { file: realpathSync(file), json: readJson(file) };
    if (dirname(dir) === dir) return null;
  }
}

function findManifest() {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) return { file, json: readJson(file) };
    if (dirname(dir) === dir) return null;
  }
}

function declared(manifest, name) {
  const out = [];
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const range = manifest?.json?.[field]?.[name];
    if (range) out.push(`${field}: ${range}`);
  }
  return out.length ? out.join(', ') : 'not declared';
}

const minor = (version) => version.split('.').slice(0, 2).join('.');

const three = findPackage('three');
const types = findPackage('@types/three');
const typescript = findPackage('typescript');
const manifest = findManifest();

console.log(`project        ${projectDir}`);
console.log(`manifest       ${manifest ? manifest.file : 'none found'}`);

if (!three) {
  console.log('three          NOT INSTALLED (no node_modules/three above this directory)');
  process.exit(1);
}

console.log(`three          ${three.json.version}  (r${three.json.version.split('.')[1]})  ${dirname(three.file)}`);
console.log(`  declared     ${declared(manifest, 'three')}`);

if (types) {
  console.log(`@types/three   ${types.json.version}  ${dirname(types.file)}`);
  console.log(`  declared     ${declared(manifest, '@types/three')}`);
  if (minor(types.json.version) !== minor(three.json.version)) {
    problems.push(
      `@types/three ${types.json.version} does not match three ${three.json.version}: ` +
        'declarations describe a different release, so a clean typecheck does not prove an export exists at runtime.',
    );
  }
} else {
  console.log('@types/three   not installed (JavaScript project, or types are missing)');
}

console.log(`typescript     ${typescript ? typescript.json.version : 'not installed'}`);

// Entry points the installed package really offers.
const entries = Object.keys(three.json.exports ?? {});
for (const entry of ['./webgpu', './tsl']) {
  if (!entries.includes(entry)) problems.push(`three ${three.json.version} has no "${entry}" entry point.`);
}
console.log(`entry points   ${entries.join('  ')}`);

// More than one copy of three breaks `instanceof` and node registration.
const copies = new Map([[three.json.version, [dirname(three.file)]]]);
function note(file) {
  if (!existsSync(file)) return;
  const real = realpathSync(file);
  const version = readJson(real).version;
  const list = copies.get(version) ?? [];
  if (!list.includes(dirname(real))) list.push(dirname(real));
  copies.set(version, list);
}
for (let dir = projectDir; ; dir = dirname(dir)) {
  const modules = join(dir, 'node_modules');
  const pnpm = join(modules, '.pnpm');
  if (existsSync(pnpm)) {
    for (const entry of readdirSync(pnpm)) {
      if (/^three@\d/.test(entry)) note(join(pnpm, entry, 'node_modules', 'three', 'package.json'));
    }
  }
  if (existsSync(modules)) {
    for (const entry of readdirSync(modules)) {
      if (entry.startsWith('.')) continue;
      const scoped = entry.startsWith('@')
        ? readdirSync(join(modules, entry)).map((name) => join(entry, name))
        : [entry];
      for (const name of scoped) note(join(modules, name, 'node_modules', 'three', 'package.json'));
    }
  }
  if (dirname(dir) === dir) break;
}
if (copies.size > 1) {
  problems.push(
    `several three versions are installed (${[...copies.keys()].join(', ')}). ` +
      'A dependency that bundles or resolves its own copy creates nodes the app renderer does not recognise.',
  );
  for (const [version, dirs] of copies) console.log(`  copy ${version}  ${dirs.join('  ')}`);
}

if (problems.length) {
  console.log('\nproblems');
  for (const problem of problems) console.log(`- ${problem}`);
  process.exit(1);
}
console.log('\nno version problems found');
