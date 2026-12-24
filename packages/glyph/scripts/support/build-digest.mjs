import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, sep } from 'node:path';

/** Digest every compiled script and Wasm module under `directory` by content alone, in the order of their names. */
export async function buildDigest(directory) {
  const names = (await readdir(directory, { recursive: true })).map((name) => name.split(sep).join('/'));
  const build = createHash('sha256');
  for (const name of names.filter((file) => /\.(js|wasm)$/.test(file)).sort()) {
    // One digest per file, so that bytes cannot move from one file to the next unseen.
    build.update(
      createHash('sha256')
        .update(await readFile(join(directory, name)))
        .digest(),
    );
  }
  return build.digest('hex').slice(0, 32);
}
