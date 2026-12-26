#!/usr/bin/env node
// Check whether names are exported by the installed three build, per entry
// point. Use it before writing an import and when a remembered name fails.
//
//   node tsl-exports.mjs [--dir projectDir] name [name ...]
//   node tsl-exports.mjs [--dir projectDir] --search pattern
//
// A name can be exported at runtime and still be absent from @types/three
// (or the reverse); compile a one-line import to check the declaration.
// Exit code 1 when a requested name is exported nowhere.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
let projectDir = '.';
let search = null;
const names = [];
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--dir') projectDir = args[++index];
  else if (args[index] === '--search') search = args[++index];
  else names.push(args[index]);
}
if (!names.length && search === null) {
  console.error('usage: tsl-exports.mjs [--dir projectDir] name [name ...] | --search pattern');
  process.exit(2);
}

function findThree(start) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const root = join(dir, 'node_modules', 'three');
    if (existsSync(join(root, 'package.json'))) return root;
    if (dirname(dir) === dir) return null;
  }
}

const root = findThree(projectDir);
if (!root) {
  console.error(`no node_modules/three found above ${resolve(projectDir)}`);
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const entryPoints = { 'three/tsl': './tsl', 'three/webgpu': './webgpu', three: '.' };
const modules = {};
for (const [specifier, key] of Object.entries(entryPoints)) {
  const target = manifest.exports?.[key];
  const file = typeof target === 'string' ? target : target?.import;
  if (!file) {
    modules[specifier] = null;
    continue;
  }
  modules[specifier] = new Set(Object.keys(await import(pathToFileURL(join(root, file)).href)));
}

console.log(`three ${manifest.version} at ${root}`);
for (const [specifier, set] of Object.entries(modules)) {
  if (set === null) console.log(`  ${specifier}: entry point missing in this version`);
}

if (search !== null) {
  const pattern = new RegExp(search, 'i');
  for (const [specifier, set] of Object.entries(modules)) {
    if (set === null) continue;
    const hits = [...set].filter((name) => pattern.test(name)).sort();
    console.log(`\n${specifier} (${hits.length})\n  ${hits.join(' ') || '-'}`);
  }
}

let missing = 0;
const everything = new Set(Object.values(modules).flatMap((set) => (set ? [...set] : [])));
for (const name of names) {
  const where = Object.entries(modules)
    .filter(([, set]) => set?.has(name))
    .map(([specifier]) => specifier);
  if (where.length) {
    console.log(`${name.padEnd(28)} ${where.join(', ')}`);
    continue;
  }
  missing++;
  const lower = name.toLowerCase();
  const near = [...everything]
    .filter((other) => other.toLowerCase().includes(lower) || lower.includes(other.toLowerCase()))
    .filter((other) => other.length > 3)
    .sort((a, b) => Math.abs(a.length - name.length) - Math.abs(b.length - name.length))
    .slice(0, 6);
  console.log(`${name.padEnd(28)} NOT EXPORTED${near.length ? `  (similar: ${near.join(', ')})` : ''}`);
}
process.exit(missing ? 1 : 0);
