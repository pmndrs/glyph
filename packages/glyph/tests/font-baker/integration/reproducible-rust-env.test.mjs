import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { reproducibleRustEnvironment, standardLibrarySource } from '../../../scripts/support/reproducible-rust-env.mjs';

const stableCrateIdRustc = fileURLToPath(new URL('../../../scripts/support/stable-crate-id-rustc.sh', import.meta.url));

test('the pinned toolchain names its standard-library source and commit', () => {
  const source = standardLibrarySource(new URL('../../../', import.meta.url).pathname);
  assert.match(source.directory, /lib[\\/]rustlib[\\/]src[\\/]rust$/);
  assert.match(source.commit, /^[0-9a-f]{40}$/);
});

test('canonical Rust builds replace host paths and ambient flags', () => {
  const environment = reproducibleRustEnvironment(
    '/checkout/text',
    {
      CARGO_HOME: '/home/runner/.cargo',
      CARGO_ENCODED_RUSTFLAGS: '--ambient-encoded-flag',
      RUSTFLAGS: '--ambient-rust-flag',
      RUSTUP_TOOLCHAIN: '1.97.1',
    },
    { directory: '/home/runner/.rustup/toolchains/pinned/lib/rustlib/src/rust', commit: 'c0ffee' },
  );

  assert.deepEqual(environment, {
    CARGO_HOME: '/home/runner/.cargo',
    CARGO_ENCODED_RUSTFLAGS:
      '--remap-path-prefix=/checkout/text=/workspace\u001f--remap-path-prefix=/home/runner/.cargo=/cargo\u001f--remap-path-prefix=/home/runner/.rustup/toolchains/pinned/lib/rustlib/src/rust=/rustc/c0ffee\u001f-Cmetadata=stable-crate-id',
    RUSTC_WRAPPER: stableCrateIdRustc,
    RUSTUP_TOOLCHAIN: '1.97.1',
  });
});

test('a Wasm crate is identified by its package, version and features, whatever Cargo hashed', () => {
  const compile = (metadata, version, ...rest) => {
    const { stdout, status } = spawnSync(
      stableCrateIdRustc,
      ['printf', '%s\\n', '--cfg', 'feature="alloc"', '-C', `metadata=${metadata}`, ...rest],
      { encoding: 'utf8', env: { ...process.env, CARGO_PKG_NAME: 'a crate', CARGO_PKG_VERSION: version } },
    );
    assert.equal(status, 0);
    return stdout;
  };
  const wasm = ['--target', 'wasm32-unknown-unknown'];
  assert.equal(
    compile('1f', '1.0.0', ...wasm),
    '--cfg\nfeature="alloc"\n-C\nmetadata=a crate 1.0.0 feature="alloc"\n--target\nwasm32-unknown-unknown\n',
  );
  assert.equal(compile('1f', '1.0.0', ...wasm), compile('2e', '1.0.0', ...wasm));
  assert.notEqual(compile('1f', '1.0.0', ...wasm), compile('1f', '2.0.0', ...wasm));
  assert.notEqual(compile('1f', '1.0.0', ...wasm), compile('1f', '1.0.0', ...wasm, '-Zforce-unstable-if-unmarked'));
  assert.match(compile('1f', '1.0.0'), /^metadata=1f$/m, 'a crate for the host keeps the ID Cargo gave it');
});

test('a shipped Wasm module names no source file, so its bytes depend on neither the machine nor a line number', async () => {
  const dist = new URL('../../../dist/', import.meta.url);
  const modules = (await readdir(dist)).filter((name) => name.endsWith('.wasm'));
  assert.ok(modules.length >= 6, modules.join(', '));
  for (const name of modules) {
    const source = /[\w./-]+\.rs\b/.exec((await readFile(new URL(name, dist))).toString('latin1'));
    assert.equal(source, null, `${name} names ${source?.[0]}`);
  }
});
