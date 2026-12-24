import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createFontBaker } from '../../../dist/font-baker/index.js';
import { validateFontArtifact } from '../../../dist/font-baker/validator.js';

const fixtureDirectory = new URL('../../../../../benches/fixtures/fonts/inter-v4.1/', import.meta.url);

test('the canonical Inter fixture bakes deterministically', async () => {
  const [wasm, source, manifestSource] = await Promise.all([
    readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
    readFile(new URL('Inter-Regular.ttf', fixtureDirectory)),
    readFile(new URL('manifest.json', fixtureDirectory), 'utf8'),
  ]);
  const manifest = JSON.parse(manifestSource);
  const sourceSha256 = createHash('sha256').update(source).digest('hex');

  assert.equal(source.byteLength, manifest.source.fontBytes);
  assert.equal(sourceSha256, manifest.source.fontSha256);

  const baker = await createFontBaker(wasm);
  const request = {
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  };
  const first = baker.bake(request);
  const second = baker.bake(request);
  const artifact = first.artifacts[0];
  const expected = manifest.bake.expectedCore;

  assert.equal(first.artifacts.length, 1);
  assert.equal(artifact.role, 'font');
  assert.equal(artifact.id, `font-${expected.shapingFingerprint}`);
  assert.equal(artifact.bytes.byteLength, expected.artifactBytes);
  assert.equal(artifact.fingerprint, expected.artifactFingerprint);
  assert.equal(artifact.fingerprint, second.artifacts[0].fingerprint);
  assert.equal(createHash('sha256').update(artifact.bytes).digest('hex'), expected.artifactSha256);
  assert.deepEqual(artifact.bytes, second.artifacts[0].bytes);
  assert.deepEqual(first.report, second.report);
  assert.deepEqual(first.warnings, []);
  assert.equal(first.report.source.bytes, source.byteLength);
  assert.deepEqual(first.report.rasters, []);
  assert.equal(first.report.shared.shaping.extentsBytes, expected.extentsBytes);
  assert.equal(first.report.shared.shaping.extentsAvailabilityBytes, expected.extentsAvailabilityBytes);
  assert.equal(
    first.report.shared.shaping.totalRawBytes,
    expected.shapingProgramBytes + expected.extentsBytes + expected.extentsAvailabilityBytes,
  );
  assert.deepEqual(first.report.transport, [
    { artifactId: artifact.id, format: 'raw', bytes: artifact.bytes.byteLength },
  ]);

  const inspected = await validateFontArtifact(artifact.bytes);
  const extension = inspected.document.extensions.PMNDRS_font;
  assert.equal(inspected.shapingProgram.byteLength, expected.shapingProgramBytes);
  assert.equal(extension.shaping.fingerprint, expected.shapingFingerprint);
  assert.equal(extension.metrics.glyphCount, expected.glyphCount);
  assert.equal(extension.metrics.unitsPerEm, expected.unitsPerEm);
  assert.equal(extension.metrics.ascender, expected.ascender);
  assert.equal(extension.metrics.descender, expected.descender);
  assert.equal(extension.metrics.lineGap, expected.lineGap);
  // Independently parsed from Inter-Regular 4.1: post and OS/2 decoration values.
  assert.equal(extension.metrics.underlinePosition, -348);
  assert.equal(extension.metrics.underlineThickness, 140);
  assert.equal(extension.metrics.strikeoutPosition, 671);
  assert.equal(extension.metrics.strikeoutSize, 140);
  assert.equal(extension.provenance.sourceFingerprint, manifest.source.fontFingerprint);
  assert.equal(inspected.khronos.validatorVersion, manifest.versions.gltfValidator);
});

test('the canonical Amiri fixture bakes deterministically', async () => {
  const directory = new URL('../../../../../benches/fixtures/fonts/amiri-1.002/', import.meta.url);
  const [wasm, source, manifestSource] = await Promise.all([
    readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
    readFile(new URL('Amiri-Regular.ttf', directory)),
    readFile(new URL('manifest.json', directory), 'utf8'),
  ]);
  const manifest = JSON.parse(manifestSource);
  assert.equal(source.byteLength, manifest.source.fontBytes);
  assert.equal(createHash('sha256').update(source).digest('hex'), manifest.source.fontSha256);

  const baker = await createFontBaker(wasm);
  const first = baker.bake({
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  });
  const second = baker.bake({
    source,
    descriptor: { formatVersion: 0, fontFaceIndex: 0 },
  });
  const artifact = first.artifacts[0];
  const expected = manifest.bake.expectedCore;
  assert.equal(artifact.bytes.byteLength, expected.artifactBytes);
  assert.equal(artifact.fingerprint, expected.artifactFingerprint);
  assert.equal(createHash('sha256').update(artifact.bytes).digest('hex'), expected.artifactSha256);
  assert.deepEqual(artifact.bytes, second.artifacts[0].bytes);

  const inspected = await validateFontArtifact(artifact.bytes);
  const extension = inspected.document.extensions.PMNDRS_font;
  assert.equal(inspected.shapingProgram.byteLength, expected.shapingProgramBytes);
  assert.equal(extension.shaping.fingerprint, expected.shapingFingerprint);
  assert.deepEqual(extension.metrics, {
    ascender: expected.ascender,
    descender: expected.descender,
    glyphCount: expected.glyphCount,
    glyphIdWidth: 16,
    lineGap: expected.lineGap,
    unitsPerEm: expected.unitsPerEm,
    underlinePosition: expected.underlinePosition,
    underlineThickness: expected.underlineThickness,
    strikeoutPosition: expected.strikeoutPosition,
    strikeoutSize: expected.strikeoutSize,
  });
  assert.equal(extension.provenance.sourceFingerprint, manifest.source.fontFingerprint);
});

test('the authenticated Noto CJK fixture bakes deterministically at the u16 limit', async () => {
  const directory = new URL('../../../../../benches/fixtures/fonts/noto-sans-cjk-2.004/', import.meta.url);
  const [wasm, source, manifestSource] = await Promise.all([
    readFile(new URL('../../../dist/font-baker.wasm', import.meta.url)),
    readFile(new URL('NotoSansCJKjp-Regular.otf', directory)),
    readFile(new URL('manifest.json', directory), 'utf8'),
  ]);
  const manifest = JSON.parse(manifestSource);
  const expected = manifest.bake.expectedCore;
  assert.equal(source.byteLength, manifest.source.fontBytes);
  assert.equal(createHash('sha256').update(source).digest('hex'), manifest.source.fontSha256);
  assert.equal(manifest.face.glyphCount, 0xffff);
  assert.equal(manifest.face.glyphIdWidth, 16);

  const baker = await createFontBaker(wasm);
  const request = {
    source,
    descriptor: { formatVersion: manifest.bake.formatVersion, fontFaceIndex: 0 },
  };
  const first = baker.bake(request);
  const second = baker.bake(request);
  assert.equal(first.artifacts.length, 1);
  assert.deepEqual(first, second, 'identical authenticated input must produce an identical bake');
  assert.deepEqual(first.warnings, []);
  const artifact = first.artifacts[0];
  assert.equal(artifact.role, 'font');
  assert.equal(artifact.id, `font-${expected.shapingFingerprint}`);
  assert.equal(artifact.bytes.byteLength, expected.artifactBytes);
  assert.equal(artifact.fingerprint, expected.artifactFingerprint);
  assert.equal(createHash('sha256').update(artifact.bytes).digest('hex'), expected.artifactSha256);

  assert.equal(first.report.source.bytes, manifest.source.fontBytes);
  assert.deepEqual(first.report.rasters, []);
  assert.equal(first.report.shared.shaping.extentsBytes, expected.extentsBytes);
  assert.equal(first.report.shared.shaping.extentsAvailabilityBytes, expected.extentsAvailabilityBytes);
  assert.equal(
    first.report.shared.shaping.totalRawBytes,
    expected.shapingProgramBytes + expected.extentsBytes + expected.extentsAvailabilityBytes,
  );
  assert.deepEqual(first.report.transport, [{ artifactId: artifact.id, format: 'raw', bytes: expected.artifactBytes }]);

  const inspected = await validateFontArtifact(artifact.bytes);
  const extension = inspected.document.extensions.PMNDRS_font;
  assert.equal(inspected.shapingProgram.byteLength, expected.shapingProgramBytes);
  assert.equal(createHash('sha256').update(inspected.shapingProgram).digest('hex'), expected.shapingProgramSha256);
  assert.equal(inspected.glyphExtents.byteLength, expected.extentsBytes);
  assert.equal(inspected.glyphExtentsAvailability.byteLength, expected.extentsAvailabilityBytes);
  assert.equal(extension.shaping.fingerprint, expected.shapingFingerprint);
  assert.deepEqual(extension.metrics, {
    ascender: expected.ascender,
    descender: expected.descender,
    glyphCount: 0xffff,
    glyphIdWidth: 16,
    lineGap: expected.lineGap,
    unitsPerEm: expected.unitsPerEm,
    underlinePosition: expected.underlinePosition,
    underlineThickness: expected.underlineThickness,
    strikeoutPosition: expected.strikeoutPosition,
    strikeoutSize: expected.strikeoutSize,
  });
  assert.equal(extension.provenance.sourceFingerprint, manifest.source.fontFingerprint);
  assert.equal(inspected.khronos.validatorVersion, manifest.versions.gltfValidator);
});
