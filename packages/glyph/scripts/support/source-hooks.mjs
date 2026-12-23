// Runs `node:test` files that import `dist` against `src` instead, so a source edit needs no rebuild.
//
//   NODE_OPTIONS="--disable-warning=ExperimentalWarning --import=<this file>" node --test tests/...
//
// NODE_OPTIONS carries it into child processes and Workers. A module with a 'use gpu' function stays in `dist`: the
// bundler plugin transforms it, and Node cannot. Wasm and generated files are read from `dist`, so build once first.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url).href;
const dist = `${root}dist/`;
const src = `${root}src/`;
const sources = new Map();

/** The `src` URL that replaces a `dist/*.js` or `src/*.js` URL, or undefined to keep it. */
function sourceFor(url) {
  const tree = [dist, src].find((prefix) => url.startsWith(prefix));
  if (tree === undefined) return undefined;
  const match = /^(.*)\.js(\?.*)?$/.exec(url.slice(tree.length));
  if (match === null) return undefined;
  const target = `${src}${match[1]}.ts`;
  let usable = sources.get(target);
  if (usable === undefined) {
    const path = fileURLToPath(target);
    usable = existsSync(path) && !readFileSync(path, 'utf8').includes("'use gpu'");
    sources.set(target, usable);
  }
  return usable ? target + (match[2] ?? '') : undefined;
}

process.setSourceMapsEnabled(true);
registerHooks({
  resolve(specifier, context, next) {
    const redirect = (source) => {
      // A script run as `node dist/x.js` asks whether it is the entry point by comparing its URL with argv[1].
      if (context.parentURL === undefined) process.argv[1] = fileURLToPath(source);
      return { url: source, format: 'module', shortCircuit: true };
    };
    if (specifier.startsWith('.') || specifier.startsWith('file:')) {
      const url = new URL(specifier, context.parentURL).href;
      const source = sourceFor(url);
      if (source !== undefined) return redirect(source);
      // A `.js` import from a source module that has no usable source is the built file.
      if (url.startsWith(src) && /\.(js|wasm)(\?|$)/.test(url)) return next(url.replace(src, dist), context);
    }
    const resolved = next(specifier, context);
    const source = sourceFor(resolved.url);
    return source === undefined ? resolved : redirect(source);
  },
  load(url, context, next) {
    if (!url.startsWith(src) || !/\.ts(\?|$)/.test(url)) return next(url, context);
    // `next` reads the file, so a hook registered before this one, such as a mutation tool, still sees it.
    const { source } = next(url, { ...context, format: 'module' });
    return {
      format: 'module',
      shortCircuit: true,
      source: stripTypeScriptTypes(String(Buffer.from(source)), {
        mode: 'transform',
        sourceMap: true,
        sourceUrl: url,
      }),
    };
  },
});
