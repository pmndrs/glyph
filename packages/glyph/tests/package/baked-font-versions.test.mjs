import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { readRuntimeFontArtifact } from '../../dist/internal/font-artifact-reader.js';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';

const repository = new URL('../../../../', import.meta.url);

test('the runtime reads every baked font of the repository but the two kept from Glyph 0.1', async () => {
  const files = execFileSync('git', ['ls-files', '-z', '*.font.glb'], {
    cwd: fileURLToPath(repository),
    encoding: 'utf8',
  });
  const refused = [];
  for (const file of files.split('\0').filter(Boolean)) {
    try {
      const { shapingProgram } = readRuntimeFontArtifact(await readFile(new URL(file, repository)));
      // A program starts with its own version, in one byte below 128.
      assert.equal(shapingProgram[0], textShaperAbi.versions.program);
    } catch (error) {
      refused.push(`${file}: ${error.message}`);
    }
  }
  const old = ['inter-abc-glyph-0.1-no-msdf', 'inter-abc-glyph-0.1'];
  assert.deepEqual(
    refused.map((line) => line.split('; ')[0]),
    old.map(
      (name) =>
        `benches/fixtures/rendering/${name}.font.glb: FONT_VERSION_INCOMPATIBLE: this font was baked for another version of @pmndrs/glyph`,
    ),
  );
});
