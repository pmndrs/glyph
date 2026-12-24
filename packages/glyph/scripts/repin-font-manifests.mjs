/* @workflow
{
  "name": "fixture:font-manifests:generate",
  "summary": "Re-pin the core bake identity recorded in each authenticated font manifest.",
  "requirements": "Built runtime packages and the authenticated source fonts.",
  "writes": "Checked-in font manifest expectedCore identities.",
  "args": []
}
*/
/* @workflow
{
  "name": "fixture:font-manifests:check",
  "summary": "Verify each font manifest still records the identity its core bake produces.",
  "requirements": "Built runtime packages and the authenticated source fonts.",
  "writes": "Nothing.",
  "args": ["--check"]
}
*/

// Re-pin each manifest's artifact length, fingerprint, and SHA-256 from a real bake: `expectedCore` is the core baker
// run on the source as it is, and `expectedPreparedCore` is what every package bake (Node, CLI, runtime Worker)
// produces, since each prepares its source first.

import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createFontBaker, validateFontArtifact } from '@pmndrs/glyph/bake';

import { prepareBakeSource } from '../dist/internal/bake-source.js';

const fontsDirectory = new URL('../../../benches/fixtures/fonts/', import.meta.url);
const check = process.argv.includes('--check');
const baker = await createFontBaker(await readFile(new URL('../dist/font-baker.wasm', import.meta.url)));
const drift = [];

for (const entry of (await readdir(fontsDirectory, { withFileTypes: true })).filter((item) => item.isDirectory())) {
  const directory = new URL(`${entry.name}/`, fontsDirectory);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  } catch {
    continue;
  }
  if (manifest.bake?.expectedCore === undefined) continue;
  const fontFile = (await readdir(directory)).find((name) => /\.(?:ttf|otf|ttc|otc)$/i.test(name));
  if (fontFile === undefined) continue;

  const source = await readFile(new URL(fontFile, directory));
  const { artifacts } = baker.bake({
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: manifest.face?.fontIndex ?? 0 },
  });
  const artifact = artifacts[0];
  const { document, shapingProgram, glyphExtents, glyphExtentsAvailability } = await validateFontArtifact(
    artifact.bytes,
  );
  const { glyphIdWidth: _, ...metrics } = document.extensions.PMNDRS_font.metrics;
  const produced = {
    artifactBytes: artifact.bytes.byteLength,
    artifactFingerprint: artifact.fingerprint,
    artifactSha256: createHash('sha256').update(artifact.bytes).digest('hex'),
    shapingFingerprint: artifact.id.replace(/^font-/u, ''),
    shapingProgramBytes: shapingProgram.byteLength,
    shapingProgramSha256: createHash('sha256').update(shapingProgram).digest('hex'),
    extentsBytes: glyphExtents.byteLength,
    extentsAvailabilityBytes: glyphExtentsAvailability.byteLength,
    ...metrics,
  };
  const faceIndex = manifest.face?.fontIndex ?? 0;
  const prepared = prepareBakeSource(baker, source, faceIndex, undefined, undefined);
  const preparedBake = baker.bake({
    source: prepared.bytes,
    descriptor: {
      formatVersion: 0,
      fontFaceIndex: prepared.preparation?.fontFaceIndex ?? faceIndex,
      ...(prepared.preparation?.droppedLayoutFeatures === undefined
        ? {}
        : { droppedLayoutFeatures: prepared.preparation.droppedLayoutFeatures }),
    },
  });
  const preparedArtifact = preparedBake.artifacts[0];
  const preparedProduced = {
    artifactBytes: preparedArtifact.bytes.byteLength,
    artifactFingerprint: preparedArtifact.fingerprint,
    artifactSha256: createHash('sha256').update(preparedArtifact.bytes).digest('hex'),
    shapingFingerprint: preparedArtifact.id.replace(/^font-/u, ''),
  };
  const stale = [
    ...Object.entries(produced).filter(([key, value]) => manifest.bake.expectedCore[key] !== value),
    ...Object.entries(preparedProduced)
      .filter(([key, value]) => manifest.bake.expectedPreparedCore?.[key] !== value)
      .map(([key, value]) => [`prepared.${key}`, value]),
  ];
  if (stale.length === 0) continue;
  if (check) {
    drift.push(`${entry.name}: ${stale.map(([key, value]) => `${key} -> ${value}`).join(', ')}`);
    continue;
  }
  manifest.bake.expectedCore = produced;
  manifest.bake.expectedPreparedCore = preparedProduced;
  const path = fileURLToPath(new URL('manifest.json', directory));
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`re-pinned ${entry.name}: ${stale.map(([key]) => key).join(', ')}\n`);
}

if (drift.length !== 0) {
  throw new Error(`font manifests no longer record what their core bake produces:\n  ${drift.join('\n  ')}`);
}
