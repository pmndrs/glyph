import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/** Asserts that every worker host built into `dist` starts its worker in the one form a bundler follows. */
export async function assertBundlerFindsWorkers(dist) {
  const hosts = [
    ['runtime-bake.js', 'runtime-bake-worker'],
    ...['bitmap', 'msdf', 'slug'].map((name) => [`runtime-bakers/${name}.js`, `runtime-bakers/${name}-worker`]),
  ];
  for (const [host, worker] of hosts) {
    const source = await readFile(new URL(host, dist), 'utf8');
    const whole = String.raw`new Worker\(\s*new URL\(["'\`](?:\.\./)+dist/${worker}\.js["'\`],\s*import\.meta\.url\),\s*\{[^}]*type:\s*["'\`]module["'\`]`;
    assert.match(source, new RegExp(whole), host);
  }
}
