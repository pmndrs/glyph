import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { constants, deflateSync, inflateSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { bakeFont, bakeProject, NodeBakeError } from '@pmndrs/glyph/bake';
import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { msdfBaker } from '@pmndrs/glyph/bakers/msdf';
import { validateBitmapArtifact } from '../../dist/bakers/bitmap-validator.js';
import { validateFontArtifact } from '@pmndrs/glyph/bake';

import { runCli } from '../../dist/node/cli.js';
import { fingerprint128, fingerprintDomain } from '../../dist/internal/content-digest.js';
import { encodeGlb } from '../../dist/internal/compose-bake.js';
import { bitmapDescriptor, bitmapRasterKey } from '../../dist/internal/bitmap-contract.js';

const fontUrl = new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url);
const smallFontUrl = new URL(
  '../../../../benches/fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf',
  import.meta.url,
);
const iconFontUrl = new URL(
  '../../../../benches/fixtures/fonts/font-awesome-free-6.7.2/fa-solid-900.ttf',
  import.meta.url,
);
const goldenUrl = new URL('../fixtures/inter-bitmap-v0.json', import.meta.url);

test('bakeFont writes exact combined embedded and external artifacts with complete reports', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-bake-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [source, goldenBytes] = await Promise.all([readFile(fontUrl), readFile(goldenUrl)]);
  const golden = JSON.parse(goldenBytes);
  const input = join(root, 'Inter-Regular.ttf');
  await writeFile(input, source);

  const embeddedOutput = join(root, 'embedded', 'Inter-Regular.font.glb');
  const embedded = await bakeFont({
    input,
    output: embeddedOutput,
    font: { fontFaceIndex: 0 },
    compression: 'none',
    rasters: [
      {
        baker: bitmapBaker,
        packaging: { artifact: 'embedded' },
        options: { strikes: [16] },
      },
    ],
  });
  assert.equal(hash(await readFile(embeddedOutput)), golden.composed.embedded.artifacts[0].sha256);
  assert.deepEqual(
    embedded.containers.map(({ totalBytes }) => totalBytes),
    golden.composed.embedded.report.containers.map(({ totalBytes }) => totalBytes),
  );
  assert.ok(embedded.transport.some(({ format }) => format === 'gzip'));
  assert.ok(embedded.transport.some(({ format }) => format === 'brotli'));
  assert.ok(embedded.execution.timingsMs.total >= 0);
  assert.ok(
    Object.entries(embedded.execution.timingsMs)
      .filter(([phase]) => phase !== 'total')
      .reduce((total, [, duration]) => total + duration, 0) <= embedded.execution.timingsMs.total,
  );
  assert.ok(embedded.execution.memory.processMaxRssBytes > 0);

  const externalOutput = join(root, 'external', 'Inter-Regular.font.glb');
  const external = await bakeFont({
    input,
    output: externalOutput,
    font: { fontFaceIndex: 0 },
    compression: 'none',
    rasters: [
      {
        baker: bitmapBaker,
        packaging: { artifact: 'external' },
        options: { strikes: [16] },
      },
    ],
  });
  for (const expected of golden.composed.external.artifacts) {
    const file = expected.role === 'font' ? externalOutput : join(root, 'external', expected.id);
    const bytes = await readFile(file);
    assert.equal(bytes.byteLength, expected.bytes);
    assert.equal(hash(bytes), expected.sha256);
  }
  assert.deepEqual(
    external.execution.outputs.map(({ role, bytes, fingerprint }) => ({ role, bytes, fingerprint })),
    golden.composed.external.artifacts.map(({ role, bytes, fingerprint }) => ({ role, bytes, fingerprint })),
  );
  // A split bake writes the core and one companion; no page is ever its own file.
  assert.equal(external.transport.filter(({ artifactId }) => artifactId.endsWith('.ktx2')).length, 0);
  assert.ok((await readdir(join(root, 'external'))).every((name) => !name.endsWith('.tmp')));
});

test('bakeFont preserves bounded raster options through the Node composition path', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-coverage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  const output = join(root, 'Inter-Regular.font.glb');
  await writeFile(input, await readFile(fontUrl));
  const options = { strikes: [16], coverage: { glyphIds: [43, 44] } };
  await bakeFont({
    input,
    output,
    font: { fontFaceIndex: 0 },
    rasters: [
      {
        baker: bitmapBaker,
        packaging: { artifact: 'embedded' },
        options,
      },
    ],
  });
  const bytes = new Uint8Array(await readFile(output));
  const core = await validateFontArtifact(bytes);
  const descriptor = bitmapDescriptor(options);
  const validated = await validateBitmapArtifact(bytes, {
    rasterKey: bitmapRasterKey(options),
    sourceFingerprint: core.sourceFingerprint,
    shapingFingerprint: core.shapingFingerprint,
    glyphCount: core.glyphCount,
    glyphIdWidth: 16,
    descriptor,
  });
  assert.equal(
    validated.coverage.reduce((count, byte) => count + byte.toString(2).replaceAll('0', '').length, 0),
    2,
  );
});

test('rolls back every earlier artifact when a later publication fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-rollback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  await writeFile(input, await readFile(fontUrl));
  const referenceOutput = join(root, 'reference', 'Inter-Regular.font.glb');
  const bakeOptions = {
    input,
    font: { fontFaceIndex: 0 },
    rasters: [
      {
        baker: bitmapBaker,
        packaging: { artifact: 'external' },
        options: { strikes: [16] },
      },
    ],
  };
  const reference = await bakeFont({ ...bakeOptions, output: referenceOutput });
  const output = join(root, 'rollback', 'Inter-Regular.font.glb');
  const previous = new Map();
  const failedTarget = reference.execution.outputs.at(-1);
  assert.ok(failedTarget);

  for (const entry of reference.execution.outputs) {
    const file = entry.role === 'font' ? output : join(dirname(output), basename(entry.file));
    if (entry === failedTarget) {
      await mkdir(file, { recursive: true });
      await writeFile(join(file, 'keep.txt'), 'previous directory');
    } else {
      const bytes = Buffer.from(`previous ${entry.role}`);
      previous.set(file, bytes);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
    }
  }

  await assert.rejects(
    bakeFont({ ...bakeOptions, output }),
    (error) => error instanceof NodeBakeError && error.reason === 'OUTPUT_TARGET_TYPE',
  );
  for (const [file, bytes] of previous) assert.deepEqual(await readFile(file), bytes);
  assert.equal(
    await readFile(join(join(dirname(output), basename(failedTarget.file)), 'keep.txt'), 'utf8'),
    'previous directory',
  );
  assert.ok((await readdir(dirname(output))).every((name) => !name.endsWith('.tmp') && !name.endsWith('.bak')));
});

test('bakeProject rejects one font declaring the same technique twice', async (t) => {
  const root = await projectFixture(32);
  t.after(() => rm(root, { recursive: true, force: true }));
  // Two strike sets belong to one raster's options, not to two rasters of one technique.
  await assert.rejects(
    bakeProject({ projectRoot: root, outputRoot: join(root, 'generated') }),
    (error) => error instanceof NodeBakeError && error.reason === 'RASTER_EXTENSION_DUPLICATE',
  );
});

test('bakeProject groups static definitions, imports only the resolved baker, and mirrors outputs', async (t) => {
  const root = await projectFixture(16);
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputRoot = join(root, 'generated');
  const report = await bakeProject({ projectRoot: root, outputRoot });
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.fonts.length, 1);
  assert.equal(report.mappings.length, 2);
  const output = join(outputRoot, 'fonts', 'Inter-Regular.font.glb');
  assert.ok(report.mappings.every(({ outputFile }) => outputFile === output));
  assert.deepEqual(
    report.fonts[0].execution.outputs.map(({ role }) => role),
    ['font'],
  );
  const outputBytes = await readFile(output);
  assert.equal(
    report.fonts[0].execution.outputs[0].fingerprint,
    fingerprint128(outputBytes, fingerprintDomain.artifact),
  );
  const validated = await validateFontArtifact(outputBytes);
  // Two declarations of one font with identical options resolve to a single embedded raster.
  assert.deepEqual(
    validated.document.extensions.PMNDRS_font.rasters.map(({ source }) => source.type),
    ['embedded'],
  );

  const repeated = await bakeProject({ projectRoot: root, outputRoot });
  assert.deepEqual(await readFile(output), outputBytes);
  assert.deepEqual(repeated.mappings, report.mappings);
  assert.deepEqual(repeated.diagnostics, report.diagnostics);
  assert.deepEqual(repeated.fonts[0].execution.outputs, report.fonts[0].execution.outputs);
});

test('bakeProject resolves each plugin descriptor once before ordering and baking', async (t) => {
  const root = await projectFixture(16, { rejectRepeatedDescriptor: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const report = await bakeProject({ projectRoot: root, outputRoot: join(root, 'generated') });
  assert.equal(report.fonts.length, 1);
  assert.deepEqual(report.diagnostics, []);
});

test('bakeProject rejects distinct sources that resolve to one output before baking', async (t) => {
  const root = await projectFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const fonts = join(root, 'public', 'fonts');
  await writeFile(join(fonts, 'Inter-Regular.otf'), await readFile(fontUrl));
  await writeFile(
    join(root, 'src', 'main.ts'),
    `
      import { glyph } from '@pmndrs/glyph'
      import { bitmap } from '@fixture/raster'
      export const ttf = glyph.fontFace('/fonts/Inter-Regular.ttf', { format: bitmap({ strikes: [16] }) })
      export const otf = glyph.fontFace('/fonts/Inter-Regular.otf', { format: bitmap({ strikes: [16] }) })
    `,
  );

  await assert.rejects(
    bakeProject({ projectRoot: root, outputRoot: join(root, 'generated') }),
    (error) => error instanceof NodeBakeError && error.reason === 'OUTPUT_CONFLICT',
  );
  await assert.rejects(readFile(join(root, 'generated', 'fonts', 'Inter-Regular.font.glb')), {
    code: 'ENOENT',
  });
});

test('the installed CLI is a thin JSON-reporting layer over bakeProject', async (t) => {
  const root = await projectFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = new URL('../../dist/node/cli.js', import.meta.url);
  const result = await run(process.execPath, [
    cli.pathname,
    'bake',
    '--project-root',
    root,
    '--output-root',
    join(root, 'cli-output'),
    '--json',
  ]);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.fonts.length, 1);
  assert.equal(report.mappings.length, 2);
  assert.deepEqual(report.diagnostics, []);
});

test('the CLI directly bakes and checks one known font from arguments', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-direct-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  const output = join(root, 'Inter.font.glb');
  const source = await readFile(fontUrl);
  await writeFile(input, source);

  const bake = captureIo();
  assert.equal(
    await runCli(['bake', '--input', input, '--output', output, '--bitmap', '16', '--json'], bake.io),
    0,
    bake.stderr(),
  );
  const report = JSON.parse(bake.stdout());
  assert.equal(report.rasters.length, 1);
  assert.equal((await validateFontArtifact(await readFile(output))).document.extensions.PMNDRS_font.rasters.length, 1);

  const check = captureIo();
  assert.equal(
    await runCli(['bake', '--input', input, '--output', output, '--bitmap', '16', '--check'], check.io),
    0,
    check.stderr(),
  );

  const subsetOutput = join(root, 'Inter-latin.font.glb');
  const subset = captureIo();
  assert.equal(
    await runCli(
      [
        'bake',
        '--input',
        input,
        '--output',
        subsetOutput,
        '--unicodes',
        'U+0061-007A,U+0020,U+0041-005A,U+0041',
        '--json',
      ],
      subset.io,
    ),
    0,
    subset.stderr(),
  );
  const subsetReport = JSON.parse(subset.stdout());
  assert.equal(subsetReport.preparation.sourceBytes, source.byteLength);
  assert.ok(subsetReport.preparation.preparedBytes < subsetReport.preparation.sourceBytes);
  assert.ok(subsetReport.preparation.glyphCount < (await validateFontArtifact(await readFile(output))).glyphCount);
  assert.equal(
    (await validateFontArtifact(await readFile(subsetOutput))).glyphCount,
    subsetReport.preparation.glyphCount,
  );
});

test('direct bake writes and checks a glyph-name lookup for its selected Unicode set', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-map-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'fa-solid-900.ttf');
  const output = join(root, 'icons.font.glb');
  const glyphMap = join(root, 'icons.json');
  await writeFile(input, await readFile(iconFontUrl));

  const bake = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC,U+F57D', '--glyph-map', glyphMap, '--json'],
      bake.io,
    ),
    0,
    bake.stderr(),
  );
  assert.deepEqual(JSON.parse(await readFile(glyphMap, 'utf8')), {
    'earth-americas': 0xf57d,
    globe: 0xf0ac,
  });
  assert.equal(JSON.parse(bake.stdout()).execution.outputs[0].file, output);

  const check = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC,U+F57D', '--glyph-map', glyphMap, '--check'],
      check.io,
    ),
    0,
    check.stderr(),
  );

  await writeFile(glyphMap, '{}\n');
  const stale = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC,U+F57D', '--glyph-map', glyphMap, '--check'],
      stale.io,
    ),
    1,
  );
  assert.match(stale.stderr(), /^STALE_GLYPH_MAP:/);
  assert.equal(await readFile(glyphMap, 'utf8'), '{}\n');
});

test('a Unicode subset of a CFF font keeps its outlines', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-cff-subset-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = fileURLToPath(
    new URL('../../../../benches/fixtures/fonts/dancing-script-3.000/DancingScript-Regular.otf', import.meta.url),
  );
  const output = join(root, 'dancing.font.glb');
  const bake = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', input, '--output', output, '--unicodes', 'U+0020-007E', '--bitmap', '16'],
      bake.io,
    ),
    0,
    bake.stderr(),
  );
  assert.ok((await readFile(output)).byteLength > 0);
});

test('the CLI check reports a missing output or glyph map as stale without baking', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-check-missing-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'fa-solid-900.ttf');
  const output = join(root, 'icons.font.glb');
  const glyphMap = join(root, 'icons.json');
  await writeFile(input, await readFile(iconFontUrl));
  const argv = ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC', '--bitmap', '16'];

  const missingFont = captureIo();
  assert.equal(await runCli([...argv, '--check'], missingFont.io), 1);
  assert.match(missingFont.stderr(), /^STALE_OUTPUT: no font exists at the requested output/);
  assert.doesNotMatch(missingFont.stderr(), /ENOENT|\n\s+at /);

  assert.equal(await runCli(argv, captureIo().io), 0);
  const missingMap = captureIo();
  assert.equal(await runCli([...argv, '--glyph-map', glyphMap, '--check'], missingMap.io), 1);
  assert.match(missingMap.stderr(), /^STALE_GLYPH_MAP: no glyph map exists at the requested path/);
  await assert.rejects(readFile(glyphMap), { code: 'ENOENT' }, 'a check never writes');

  const yes = captureIo();
  assert.equal(await runCli([...argv, '--yes'], yes.io), 2, 'the CLI never prompts, so --yes is not an option');
  assert.match(yes.stderr(), /^Unknown argument: --yes/);
});

test('glyph-map aliases fail before either direct bake output is published', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-map-alias-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'fa-solid-900.ttf');
  const output = join(root, 'icons.font.glb');
  const glyphMap = join(root, 'icons.json');
  await writeFile(input, await readFile(iconFontUrl));

  const ambiguous = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC,U+1F310', '--glyph-map', glyphMap],
      ambiguous.io,
    ),
    1,
  );
  assert.match(ambiguous.stderr(), /^AMBIGUOUS_GLYPH_NAME:/);
  await assert.rejects(readFile(output), { code: 'ENOENT' });
  await assert.rejects(readFile(glyphMap), { code: 'ENOENT' });
});

test('pre-cancellation and source/output overlap fail before filesystem mutation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-errors-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'font.ttf');
  await writeFile(input, await readFile(fontUrl));
  await assert.rejects(
    bakeFont({ input, output: input, font: { fontFaceIndex: 0 } }),
    (error) => error instanceof NodeBakeError && error.reason === 'OUTPUT_OVERLAPS_INPUT',
  );
  const aliasedOutput = join(root, 'font.font.glb');
  await link(input, aliasedOutput);
  await assert.rejects(
    bakeFont({ input, output: aliasedOutput, font: { fontFaceIndex: 0 } }),
    (error) => error instanceof NodeBakeError && error.reason === 'OUTPUT_OVERLAPS_INPUT',
  );

  const controller = new AbortController();
  controller.abort(new Error('fixture cancellation'));
  const output = join(root, 'never.font.glb');
  await assert.rejects(
    bakeFont({ input, output, font: { fontFaceIndex: 0 }, signal: controller.signal }),
    /fixture cancellation/,
  );
  await assert.rejects(readFile(output), { code: 'ENOENT' });
});

test('a companion is named from its core font, so a package-owned ID never reaches disk', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-unsafe-artifact-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'font.ttf');
  const output = join(root, 'font.glb');
  await writeFile(input, await readFile(fontUrl));
  const unsafeBaker = {
    ...bitmapBaker,
    async bake(request) {
      const result = await bitmapBaker.bake(request);
      return {
        ...result,
        artifacts: result.artifacts.map((artifact) =>
          artifact.role === 'raster' ? { ...artifact, id: '../escape.glb' } : artifact,
        ),
      };
    },
  };

  // The package no longer names the file, so its ID is ignored rather than sanitized.
  await bakeFont({
    input,
    output,
    font: { fontFaceIndex: 0 },
    rasters: [{ baker: unsafeBaker, packaging: { artifact: 'external' }, options: { strikes: [16] } }],
  });
  await readFile(join(root, 'font.bitmap.glb'));
  await assert.rejects(readFile(join(root, '..', 'escape.glb')), { code: 'ENOENT' });
});

test('bakeFont reports what a raster baker warned about', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-raster-warning-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const warning = { code: 'RASTER_NOTE', message: 'something its author should know', path: '/glyphs/7' };
  const report = await bakeFont({
    input: fontUrl,
    output: join(root, 'font.glb'),
    font: { fontFaceIndex: 0 },
    rasters: [
      {
        baker: {
          ...bitmapBaker,
          bake: async (request) => ({ ...(await bitmapBaker.bake(request)), warnings: [warning] }),
        },
        packaging: { artifact: 'embedded' },
        options: { strikes: [16] },
      },
    ],
  });
  assert.deepEqual(report.warnings, [warning]);

  const quiet = await bakeFont({
    input: fontUrl,
    output: join(root, 'quiet.glb'),
    font: { fontFaceIndex: 0 },
    rasters: [{ baker: bitmapBaker, packaging: { artifact: 'embedded' }, options: { strikes: [16] } }],
  });
  assert.equal(quiet.warnings, undefined);
});

test("a project bake prints each font's warnings with the file they are about and still succeeds", async (t) => {
  const warning = { code: 'RASTER_NOTE', message: 'something its author should know', path: '/glyphs/7' };
  const root = await projectFixture(16, { warning });
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputRoot = join(root, 'generated');
  const bake = captureIo();
  assert.equal(await runCli(['bake', '--project-root', root, '--output-root', outputRoot], bake.io), 0);
  assert.equal(
    bake.stderr(),
    `RASTER_NOTE: something its author should know (${join(outputRoot, 'fonts', 'Inter-Regular.font.glb')})\n`,
  );
});

test('rejects a lying plugin descriptor before calling its baker or publishing output', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-node-invalid-descriptor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'font.glb');
  let bakeCalled = false;
  const invalidBaker = {
    ...bitmapBaker,
    descriptor: () => new Date(0),
    async bake(request) {
      bakeCalled = true;
      return bitmapBaker.bake(request);
    },
  };

  await assert.rejects(
    bakeFont({
      input: fontUrl,
      output,
      font: { fontFaceIndex: 0 },
      rasters: [
        {
          baker: invalidBaker,
          packaging: { artifact: 'embedded' },
          options: { strikes: [16] },
        },
      ],
    }),
    /plain JSON objects/,
  );
  assert.equal(bakeCalled, false);
  await assert.rejects(readFile(output), { code: 'ENOENT' });
});

test('the CLI prints a font the baker cannot parse as one reason line', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-invalid-font-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'not-a-font.ttf');
  const output = join(root, 'not-a-font.font.glb');
  await writeFile(input, 'not a font\n');

  const invalid = captureIo();
  assert.equal(await runCli(['bake', '--input', input, '--output', output, '--bitmap', '16'], invalid.io), 1);
  assert.equal(invalid.stdout(), '');
  assert.match(invalid.stderr(), /^INVALID_FONT: failed to parse font face 0: [^\n]+\n$/);
  await assert.rejects(readFile(output), { code: 'ENOENT' }, 'a failed bake publishes nothing');
});

// Permission bits do not bind root, and Windows has no POSIX modes.
const permissionsEnforced = process.platform !== 'win32' && process.getuid?.() !== 0;

test('the CLI prints an input it cannot read as one reason line', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-unreadable-input-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'out.font.glb');
  const missing = join(root, 'missing.ttf');
  const locked = join(root, 'locked.ttf');
  await writeFile(locked, await readFile(iconFontUrl));
  await chmod(locked, 0o000);

  const cases = [
    [missing, 'no such file or directory'],
    [root, 'it is not a file'],
    ...(permissionsEnforced ? [[locked, 'permission denied']] : []),
  ];
  for (const [input, problem] of cases) {
    const bake = captureIo();
    assert.equal(await runCli(['bake', '--input', input, '--output', output, '--bitmap', '16'], bake.io), 1, input);
    assert.equal(bake.stdout(), '');
    assert.equal(bake.stderr(), `INPUT_UNREADABLE: cannot read the font input: ${problem} (${input})\n`);
  }
  await assert.rejects(readFile(output), { code: 'ENOENT' }, 'a failed bake publishes nothing');

  const glyphs = captureIo();
  assert.equal(await runCli(['glyphs', missing], glyphs.io), 1);
  assert.equal(
    glyphs.stderr(),
    `INPUT_UNREADABLE: cannot read the font input: no such file or directory (${missing})\n`,
  );
});

test('the CLI prints an output it cannot write as one reason line', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-unwritable-output-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'fa-solid-900.ttf');
  await writeFile(input, await readFile(iconFontUrl));
  const argv = ['bake', '--input', input, '--unicodes', 'U+F0AC', '--bitmap', '16'];

  // A regular file where the output's directory should be.
  const underFile = join(input, 'icons.font.glb');
  const notDirectory = captureIo();
  assert.equal(await runCli([...argv, '--output', underFile], notDirectory.io), 1);
  assert.equal(
    notDirectory.stderr(),
    `OUTPUT_UNWRITABLE: cannot write the output: a parent path is not a directory (${underFile})\n`,
  );

  if (permissionsEnforced) {
    const readOnly = join(root, 'read-only');
    await mkdir(readOnly);
    await chmod(readOnly, 0o555);
    const output = join(readOnly, 'icons.font.glb');
    for (const extra of [[], ['--glyph-map', join(root, 'icons.json')]]) {
      const denied = captureIo();
      assert.equal(await runCli([...argv, '--output', output, ...extra], denied.io), 1, extra.join(' '));
      assert.equal(denied.stderr(), `OUTPUT_UNWRITABLE: cannot write the output: permission denied (${output})\n`);
      assert.deepEqual(await readdir(readOnly), [], 'nothing is left behind');
    }
    // A directory the bake would have to create is named.
    const nested = join(readOnly, 'fonts', 'icons.font.glb');
    const directory = captureIo();
    assert.equal(await runCli([...argv, '--output', nested], directory.io), 1);
    assert.equal(
      directory.stderr(),
      `OUTPUT_UNWRITABLE: cannot write the output: permission denied at ${join(readOnly, 'fonts')} (${nested})\n`,
    );
  }
});

test('a file-system failure outside the paths the CLI was given keeps its stack', async (t) => {
  if (process.platform === 'win32') return t.skip('os.tmpdir() reads TEMP, not TMPDIR, on Windows');
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-internal-failure-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'fa-solid-900.ttf');
  const output = join(root, 'icons.font.glb');
  await writeFile(input, await readFile(iconFontUrl));
  const argv = ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC', '--bitmap', '16'];
  assert.equal(await runCli(argv, captureIo().io), 0);

  // A check stages its rebuild in the system temporary directory, which no argument names.
  const temporary = process.env.TMPDIR;
  process.env.TMPDIR = join(root, 'no-such-temporary-directory');
  const check = captureIo();
  try {
    assert.equal(await runCli([...argv, '--check'], check.io), 1);
  } finally {
    if (temporary === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = temporary;
  }
  assert.match(check.stderr(), /^Error: ENOENT: no such file or directory, mkdtemp [^\n]+\n\s+at /);
});

test('CLI help and malformed arguments are deterministic and side-effect free', async () => {
  const help = captureIo();
  assert.equal(await runCli(['--help'], help.io), 0);
  assert.match(help.stdout(), /^Usage: glyph <command>/);
  assert.match(help.stdout(), /glyph <command> --help/);
  assert.equal(help.stderr(), '');

  const bakeHelp = captureIo();
  assert.equal(await runCli(['bake', '--help'], bakeHelp.io), 0);
  assert.match(bakeHelp.stdout(), /^Usage:\n  glyph bake/);
  assert.match(bakeHelp.stdout(), /U\+0020-007E,U\+00A0-00FF,U\+4E00-9FFF/);
  assert.match(bakeHelp.stdout(), /Selects code points, not raw glyph IDs/);
  assert.doesNotMatch(bakeHelp.stdout(), /HarfBuzz|hb-subset/);

  const glyphHelp = captureIo();
  assert.equal(await runCli(['glyphs', '--help'], glyphHelp.io), 0);
  assert.match(glyphHelp.stdout(), /^Usage: glyph glyphs <font>/);
  assert.match(glyphHelp.stdout(), /glyph names retained in its post or/);

  const version = captureIo();
  assert.equal(await runCli(['--version'], version.io), 0);
  assert.match(version.stdout(), /^@pmndrs\/glyph \d+\.\d+\.\d+\n$/);

  const malformed = captureIo();
  assert.equal(await runCli(['bake', '--output-root'], malformed.io), 2);
  assert.equal(malformed.stdout(), '');
  assert.match(malformed.stderr(), /^--output-root requires a value/);
  assert.match(malformed.stderr(), /Usage:\n  glyph bake/);

  const unknown = captureIo();
  assert.equal(await runCli(['inspect'], unknown.io), 2);
  assert.equal(unknown.stdout(), '');
  assert.match(unknown.stderr(), /^Unknown command: inspect/);
  assert.match(unknown.stderr(), /Usage: glyph <command>/);
});

test('the CLI surfaces font-provided icon names as JSON and reusable Unicode sets', async () => {
  const json = captureIo();
  assert.equal(await runCli(['glyphs', fileURLToPath(iconFontUrl), '--name', 'globe', '--json'], json.io), 0);
  assert.deepEqual(JSON.parse(json.stdout()).glyphs, [
    { unicode: 'U+F0AC', codePoint: 0xf0ac, glyphId: 537, name: 'globe' },
    { unicode: 'U+1F310', codePoint: 0x1f310, glyphId: 537, name: 'globe' },
  ]);

  const unicodeSet = captureIo();
  assert.equal(
    await runCli(
      ['glyphs', fileURLToPath(iconFontUrl), '--name=globe', '--name', 'earth-americas', '--unicode-set'],
      unicodeSet.io,
    ),
    0,
  );
  assert.equal(unicodeSet.stdout(), 'U+F0AC,U+F57D,U+1F30E,U+1F310\n');

  const flagValue = captureIo();
  assert.equal(await runCli(['glyphs', fileURLToPath(iconFontUrl), '--json=true'], flagValue.io), 2);
  assert.match(flagValue.stderr(), /^--json does not take a value/);
});

async function projectFixture(secondStrike = 16, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-project-bake-'));
  const packageRoot = join(root, 'node_modules', '@fixture', 'raster');
  await Promise.all([
    mkdir(join(root, 'src'), { recursive: true }),
    mkdir(join(root, 'public', 'fonts'), { recursive: true }),
    mkdir(packageRoot, { recursive: true }),
  ]);
  // An MSDF bake of all of Inter is slow, so that fixture's font file holds 155 glyphs instead.
  await Promise.all([
    writeFile(
      join(root, 'public', 'fonts', 'Inter-Regular.ttf'),
      await readFile(options.msdf ? smallFontUrl : fontUrl),
    ),
    writeFile(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'esnext',
          moduleResolution: 'bundler',
          target: 'es2022',
          strict: true,
        },
        include: ['src'],
      }),
    ),
    writeFile(
      join(packageRoot, 'package.json'),
      JSON.stringify({
        name: '@fixture/raster',
        version: '1.0.0',
        type: 'module',
        exports: {
          '.': { types: './index.d.ts', import: './index.js' },
          './bakers/bitmap': { types: './index.d.ts', import: './baker.js' },
          './bakers/msdf': { types: './index.d.ts', import: './msdf-baker.js' },
          './package.json': './package.json',
        },
        pmndrs: { glyph: { bitmap: './bakers/bitmap', msdf: './bakers/msdf' } },
      }),
    ),
    writeFile(
      join(packageRoot, 'index.d.ts'),
      'export declare function bitmap(options: { strikes: readonly number[] }): unknown\n' +
        'export declare function msdf(options: { emSize: number }): unknown\n',
    ),
    writeFile(
      join(packageRoot, 'index.js'),
      'export const bitmap = (options) => options\nexport const msdf = (options) => options\n',
    ),
    writeFile(
      join(packageRoot, 'msdf-baker.js'),
      `export { default } from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/bakers/msdf.js', import.meta.url))).href)}\n`,
    ),
    writeFile(
      join(packageRoot, 'baker.js'),
      options.thirdParty
        ? `
          import bitmapBaker from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/bakers/bitmap.js', import.meta.url))).href)}
          import { fingerprint128, fingerprintDomain } from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/internal/content-digest.js', import.meta.url))).href)}
          import { compatibilityFingerprint, deriveRasterKey } from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/internal/raster-identity.js', import.meta.url))).href)}
          export default {
            ...bitmapBaker,
            extension: 'EXT_fixture_raster',
            // Bakes as Bitmap, then renames the extension and restates the identities that depend on its name. Each
            // replacement has the length of what it replaces, so the GLB keeps its layout.
            bake: async (request) => {
              const { kind, extension, version } = bitmapBaker
              const rasterKey = deriveRasterKey({ descriptor: request.descriptor, extension, kind, version })
              const result = await bitmapBaker.bake({ ...request, rasterKey })
              const identity = (key) =>
                compatibilityFingerprint({
                  glyphCount: request.font.glyphCount,
                  glyphIdWidth: 16,
                  kind,
                  rasterKey: key,
                  shaping: request.font.shapingFingerprint,
                  source: request.font.sourceFingerprint,
                  version,
                })
              const artifacts = result.artifacts.map((artifact) => {
                const renamed = Buffer.from(artifact.bytes)
                  .toString('latin1')
                  .replaceAll(extension, 'EXT_fixture_raster')
                  .replaceAll(identity(rasterKey), identity(request.rasterKey))
                  .replaceAll(rasterKey, request.rasterKey)
                const bytes = new Uint8Array(Buffer.from(renamed, 'latin1'))
                return { ...artifact, bytes, fingerprint: fingerprint128(bytes, fingerprintDomain.artifact) }
              })
              return { ...result, rasterKey: request.rasterKey, extension: 'EXT_fixture_raster', artifacts }
            },
          }
        `
        : options.rejectRepeatedDescriptor
          ? `
          import bitmapBaker from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/bakers/bitmap.js', import.meta.url))).href)}
          let descriptorCalls = 0
          export default {
            ...bitmapBaker,
            descriptor(value) {
              descriptorCalls += 1
              if (descriptorCalls > 1) throw new Error('descriptor evaluated more than once')
              return bitmapBaker.descriptor(value)
            },
          }
        `
          : options.warning !== undefined
            ? `
          import bitmapBaker from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/bakers/bitmap.js', import.meta.url))).href)}
          export default {
            ...bitmapBaker,
            bake: async (request) => ({ ...(await bitmapBaker.bake(request)), warnings: [${JSON.stringify(options.warning)}] }),
          }
        `
            : `export { default } from ${JSON.stringify(pathToFileURL(await realpath(new URL('../../dist/bakers/bitmap.js', import.meta.url))).href)}\n`,
    ),
    writeFile(
      join(root, 'src', 'main.ts'),
      `
        import { glyph } from '@pmndrs/glyph'
        import { bitmap${options.msdf ? ', msdf' : ''} } from '@fixture/raster'
        ${options.msdf ? "export const third = glyph.fontFace('/fonts/Inter-Regular.ttf', { format: msdf({ emSize: 16 }) })" : ''}
        const strikes = [16] as const
        export const first = glyph.fontFace('/fonts/Inter-Regular.ttf', { format: bitmap({ strikes }) })
        export const duplicate = glyph.fontFace('/fonts/Inter-Regular.ttf', { format: bitmap({ strikes: [${secondStrike}] }) })
      `,
    ),
  ]);
  return root;
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function captureIo() {
  const output = [];
  const errors = [];
  return {
    io: {
      stdout: { write: (value) => output.push(value) },
      stderr: { write: (value) => errors.push(value) },
    },
    stdout: () => output.join(''),
    stderr: () => errors.join(''),
  };
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', reject);
    child.once('exit', (code) => {
      resolvePromise({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

test('a bake is skipped only when the artifact on disk is the whole result the request asks for', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-freshness-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  await writeFile(input, await readFile(fontUrl));
  const output = join(root, 'Inter.font.glb');
  const rasterCount = async () =>
    (await validateFontArtifact(await readFile(output))).document.extensions.PMNDRS_font.rasters.length;
  const bake = async (argv) => {
    const io = captureIo();
    assert.equal(
      await runCli(['bake', '--input', input, '--output', output, '--unicodes', 'U+0041', ...argv], io.io),
      0,
      io.stderr(),
    );
    return io.stdout();
  };

  await bake(['--bitmap', '16']);
  assert.match(await bake(['--bitmap', '16']), /is up to date/);

  // Packaging decides which files a bake writes, so a split request is not satisfied by a packed
  // font even though every raster in it is compatible.
  assert.doesNotMatch(await bake(['--bitmap', '16', '--split']), /is up to date/);
  assert.equal(
    (await validateFontArtifact(await readFile(output))).document.extensions.PMNDRS_font.rasters[0].source.type,
    'external',
  );
  await readFile(join(root, 'Inter.bitmap.glb'));

  // A bake publishes the whole font, so an extra raster on disk means the request would remove it.
  // Comparing the requested rasters as a subset would make a font impossible to shrink.
  await bake(['--bitmap', '16', '--msdf', '--force']);
  assert.equal(await rasterCount(), 2);
  assert.doesNotMatch(await bake(['--bitmap', '16']), /is up to date/);
  assert.equal(await rasterCount(), 1);

  const hasOutlines = async () =>
    (await validateFontArtifact(await readFile(output))).document.extensions.PMNDRS_font.outlines !== undefined;
  assert.doesNotMatch(await bake(['--bitmap', '16', '--outlines']), /is up to date/);
  assert.equal(await hasOutlines(), true);
  assert.match(await bake(['--bitmap', '16', '--outlines']), /is up to date/);
  assert.doesNotMatch(await bake(['--bitmap', '16']), /is up to date/);
  assert.equal(await hasOutlines(), false);
});

function renameCompanion({ PMNDRS_font }, uri) {
  PMNDRS_font.rasters[0].source.uri = uri;
}

test('a split bake with several rasters and a glyph map publishes, checks and reuses every file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-split-map-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'fa-solid-900.ttf');
  await writeFile(input, await readFile(iconFontUrl));
  const output = join(root, 'icons.font.glb');
  const files = ['icons.font.glb', 'icons.bitmap.glb', 'icons.msdf.glb', 'icons.slug.glb'].map((name) =>
    join(root, name),
  );
  const cli = async (extra, expected = 0) => {
    const io = captureIo();
    const argv = ['bake', '--input', input, '--output', output, '--unicodes', 'U+F0AC', '--split'];
    assert.equal(await runCli([...argv, '--bitmap', '16', '--msdf', '--slug', ...extra], io.io), expected, io.stderr());
    return io;
  };
  const glyphMap = ['--glyph-map', join(root, 'icons.json')];

  const { execution } = JSON.parse((await cli([...glyphMap, '--json'])).stdout());
  assert.deepEqual(execution.outputs.map(({ file }) => file).sort(), files.toSorted());
  const mapped = await Promise.all(files.map((file) => readFile(file)));
  await cli([...glyphMap, '--check']);
  assert.match((await cli([])).stdout(), /is up to date/);
  await cli(['--force']);
  assert.deepEqual(await Promise.all(files.map((file) => readFile(file))), mapped);

  // Only the last companion is damaged, so every one must be read.
  await writeFile(files.at(-1), 'garbage');
  assert.match((await cli(['--check'], 1)).stderr(), /STALE_OUTPUT.*icons\.slug\.glb/);
  assert.match((await cli(['--glyph-map', files.at(-1)], 1)).stderr(), /OUTPUT_CONFLICT/);
  assert.doesNotMatch((await cli([])).stdout(), /is up to date/);
  assert.deepEqual(await readFile(files.at(-1)), mapped.at(-1));
});

/** The storage each built-in raster declares under its default compression. */
const compressedRasters = [
  { flags: ['--msdf'], companion: 'msdf', extension: 'PMNDRS_font_distance_field', encoding: 'rows-up' },
  { flags: ['--slug'], companion: 'slug', extension: 'PMNDRS_font_slug', encoding: 'delta-split' },
  { flags: ['--bitmap', '16'], companion: 'bitmap', extension: 'PMNDRS_font_bitmap', encoding: 'split' },
];

/** Each algorithm: how to ask for it, to undo it, and to write one stream the way a bake does or another build might. */
const algorithms = [
  {
    compression: 'deflate',
    // The default needs no flag.
    chosen: [],
    decompress: inflateSync,
    compress: (bytes) => deflateSync(bytes, { level: 9 }),
    otherwise: (bytes) => deflateSync(bytes, { level: 1 }),
  },
  {
    compression: 'zstd',
    chosen: ['--compression=zstd'],
    decompress: zstdDecompressSync,
    compress: (bytes) => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }),
    otherwise: (bytes) => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 1 } }),
  },
];

for (const [{ flags, companion, extension, encoding }, algorithm] of compressedRasters.flatMap((raster) =>
  algorithms.map((each) => [raster, each]),
)) {
  const { compression, chosen, compress, otherwise } = algorithm;
  test(`${companion} freshness and --check follow --compression against ${compression}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-compression-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const input = join(root, 'Inter-Regular.ttf');
    await writeFile(input, await readFile(fontUrl));
    const output = join(root, 'Inter.font.glb');
    const argv = ['bake', '--input', input, '--output', output, '--unicodes', 'U+0041-0043', ...flags];
    const written = (bytes) => rasterStorage(bytes, extension);
    const COMPRESSED = [0, encoding, compression, []];
    const NONE = [0, 'ktx2', 'none', ['ktx2']];
    const cli = async (extra, expected = 0) => {
      const io = captureIo();
      assert.equal(await runCli([...argv, ...extra], io.io), expected, io.stderr());
      return io;
    };
    const stale = async (extra) => assert.match((await cli([...extra, '--check'], 1)).stderr(), /STALE_OUTPUT/);

    await cli(chosen);
    const compressed = await readFile(output);
    assert.deepEqual(written(compressed), COMPRESSED);
    for (const spelling of [[`--compression=${compression}`], ['--compression', compression]]) {
      assert.match((await cli(spelling)).stdout(), /is up to date/);
      await cli([...spelling, '--force']);
      assert.deepEqual(await readFile(output), compressed);
    }
    await cli([...chosen, '--check']);
    await stale(['--compression=none']);
    await stale(algorithms.find((other) => other !== algorithm).chosen);

    assert.doesNotMatch((await cli(['--compression=none'])).stdout(), /is up to date/);
    const plain = await readFile(output);
    assert.deepEqual(written(plain), NONE);
    assert.ok(compressed.byteLength < plain.byteLength);
    assert.match((await cli(['--compression', 'none'])).stdout(), /is up to date/);
    await cli(['--compression=none', '--check']);
    await stale(chosen);
    assert.doesNotMatch((await cli(chosen)).stdout(), /is up to date/);
    assert.deepEqual(await readFile(output), compressed);

    // A file from before the storage fields holds the same data as `none`, but is not what a bake writes now.
    const older = rewriteDocument(plain, (document) => {
      delete document.extensions[extension].payloadEncoding;
      delete document.extensions[extension].compression;
    });
    for (const [asked, expected] of [
      [['--compression=none'], plain],
      [chosen, compressed],
    ]) {
      await writeFile(output, older);
      await stale(asked);
      assert.doesNotMatch((await cli(asked)).stdout(), /is up to date/);
      assert.deepEqual(await readFile(output), expected);
    }

    // The same filtered bytes compressed another way are the same bake.
    const recompressed = recompress(compressed, algorithm, otherwise);
    assert.ok(!recompressed.equals(compressed));
    await writeFile(output, recompressed);
    await cli([...chosen, '--check']);
    let changed = false;
    const otherData = recompress(compressed, algorithm, (filtered) => {
      if (!changed) filtered[filtered.length >> 1] ^= 1;
      changed = true;
      return compress(filtered);
    });
    // Node returns what it has of a stream that was cut off, and the loader rejects it.
    const cut = recompress(compressed, algorithm, (filtered) => compress(filtered).subarray(0, -1));
    for (const bytes of [
      otherData,
      cut,
      recompress(compressed, algorithm, () => Buffer.from('not a stream')),
      Buffer.from('garbage'),
    ]) {
      await writeFile(output, bytes);
      await stale(chosen);
    }

    // The loader rejects bytes after a stream, so the file is stale to --check and to a plain bake.
    let trailed = false;
    const trailing = recompress(compressed, algorithm, (filtered) => {
      const stream = compress(filtered);
      if (trailed) return stream;
      trailed = true;
      return Buffer.concat([stream, Buffer.from([0])]);
    });
    await writeFile(output, trailing);
    await stale(chosen);
    assert.doesNotMatch((await cli(chosen)).stdout(), /is up to date/);
    assert.deepEqual(await readFile(output), compressed);

    for (const [asked, storage] of [
      [chosen, COMPRESSED],
      [['--compression=none'], NONE],
    ]) {
      await cli([...asked, '--split']);
      assert.deepEqual(written(await readFile(join(root, `Inter.${companion}.glb`))), storage);
      const core = (await validateFontArtifact(await readFile(output))).document.extensions.PMNDRS_font;
      assert.deepEqual(
        core.rasters.map(({ version, source }) => [version, source.type]),
        [[0, 'external']],
      );
      await cli([...asked, '--split', '--check']);
      assert.match((await cli([...asked, '--split'])).stdout(), /is up to date/);
    }

    // A split bake is the core and its companion: either one missing or changed makes the pair stale.
    const splitCore = await readFile(output);
    const companionFile = join(root, `Inter.${companion}.glb`);
    await stale([...chosen, '--split']);
    await cli([...chosen, '--split']);
    const splitCompanion = await readFile(companionFile);
    await writeFile(companionFile, recompress(splitCompanion, algorithm, otherwise));
    await cli([...chosen, '--split', '--check']);
    await writeFile(companionFile, splitCompanion);
    for (const damage of [
      () => rm(companionFile),
      () => writeFile(companionFile, 'garbage'),
      () =>
        writeFile(
          companionFile,
          recompress(splitCompanion, algorithm, () => Buffer.from('not a stream')),
        ),
      () =>
        writeFile(
          output,
          rewriteDocument(splitCore, ({ extensions }) => renameCompanion(extensions, 'Other.glb')),
        ),
    ]) {
      await damage();
      await stale([...chosen, '--split']);
      assert.doesNotMatch((await cli([...chosen, '--split'])).stdout(), /is up to date/);
      assert.deepEqual(await readFile(output), splitCore);
      assert.deepEqual(await readFile(companionFile), splitCompanion);
    }

    for (const spelling of [
      ['--compression=ktx2'],
      ['--compression', 'brotli'],
      ['--compression='],
      ['--compression'],
      ['--compression', '--force'],
      ['--compression=none', '--compression=none'],
    ]) {
      assert.match(
        (await cli(spelling, 2)).stderr(),
        /--compression takes "deflate" \(the default\), "zstd" or "none" \(uncompressed\), once/,
      );
    }
  });
}

test('a project bake compresses every built-in raster unless told not to', async (t) => {
  const root = await projectFixture(16, { msdf: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputRoot = join(root, 'generated');
  const output = join(outputRoot, 'fonts', 'Inter-Regular.font.glb');
  const project = ['bake', '--project-root', root, '--output-root', outputRoot];
  const written = async () => {
    const bytes = await readFile(output);
    return ['PMNDRS_font_distance_field', 'PMNDRS_font_bitmap'].map((extension) =>
      rasterStorage(bytes, extension).slice(1, 3),
    );
  };
  const DEFLATE = [
    ['rows-up', 'deflate'],
    ['split', 'deflate'],
  ];
  const NONE = [
    ['ktx2', 'none'],
    ['ktx2', 'none'],
  ];

  assert.equal(await runCli(project, captureIo().io), 0);
  const compressed = await readFile(output);
  assert.deepEqual(await written(), DEFLATE);
  await bakeProject({ projectRoot: root, outputRoot, compression: 'deflate' });
  assert.deepEqual(await readFile(output), compressed);
  const io = captureIo();
  assert.equal(await runCli([...project, '--compression=none'], io.io), 0, io.stderr());
  assert.deepEqual(await written(), NONE);
  await bakeProject({ projectRoot: root, outputRoot });
  assert.deepEqual(await readFile(output), compressed);
  await bakeProject({ projectRoot: root, outputRoot, compression: 'none' });
  assert.deepEqual(await written(), NONE);
});

test('a project bake takes zstd from the command line and from its option', async (t) => {
  const root = await projectFixture(16);
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputRoot = join(root, 'generated');
  const output = join(outputRoot, 'fonts', 'Inter-Regular.font.glb');
  const project = ['bake', '--project-root', root, '--output-root', outputRoot];
  assert.equal(await runCli([...project, '--compression=zstd'], captureIo().io), 0);
  const written = await readFile(output);
  assert.deepEqual(rasterStorage(written, 'PMNDRS_font_bitmap'), [0, 'split', 'zstd', []]);
  await bakeProject({ projectRoot: root, outputRoot });
  assert.notDeepEqual(await readFile(output), written);
  await bakeProject({ projectRoot: root, outputRoot, compression: 'zstd' });
  assert.deepEqual(await readFile(output), written);
});

test('a project bake with only third-party rasters leaves them as their baker wrote them', async (t) => {
  const root = await projectFixture(16, { thirdParty: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputRoot = join(root, 'generated');
  const output = join(outputRoot, 'fonts', 'Inter-Regular.font.glb');
  await bakeProject({ projectRoot: root, outputRoot });
  const written = await readFile(output);
  assert.deepEqual(rasterStorage(written, 'EXT_fixture_raster'), [0, 'ktx2', 'none', ['ktx2']]);
  await bakeProject({ projectRoot: root, outputRoot, compression: 'none' });
  assert.deepEqual(await readFile(output), written);
});

function glbDocument(bytes) {
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
}

/** A raster's version, its storage fields and the distinct page containers it declares. */
function rasterStorage(bytes, extension) {
  const raster = glbDocument(bytes).extensions[extension];
  const declared = JSON.stringify(raster).matchAll(/"container":"([^"]+)"/g);
  return [
    raster.version,
    raster.payloadEncoding,
    raster.compression,
    [...new Set([...declared].map(([, container]) => container))],
  ];
}

/** The GLB with its JSON edited and its binary chunk kept. */
function rewriteDocument(bytes, edit) {
  const document = glbDocument(bytes);
  edit(document);
  const binary = bytes.subarray(
    28 + bytes.readUInt32LE(12),
    28 + bytes.readUInt32LE(12) + document.buffers[0].byteLength,
  );
  return Buffer.from(encodeGlb(document, binary));
}

/** Rewrites every compressed stream as `write(decompressed)`, keeping the view order. */
function recompress(bytes, { decompress }, write) {
  const document = glbDocument(bytes);
  const binary = bytes.subarray(28 + bytes.readUInt32LE(12));
  const views = document.bufferViews.map(({ byteOffset = 0, byteLength }) =>
    binary.subarray(byteOffset, byteOffset + byteLength),
  );
  for (const [index, view] of views.entries()) {
    let filtered;
    try {
      filtered = decompress(view);
    } catch {
      continue;
    }
    views[index] = write(filtered);
  }
  let length = 0;
  for (const [index, view] of views.entries()) {
    length = Math.ceil(length / 4) * 4;
    Object.assign(document.bufferViews[index], { byteOffset: length, byteLength: view.byteLength });
    length += view.byteLength;
  }
  document.buffers[0].byteLength = length;
  return Buffer.from(
    encodeGlb(
      document,
      Buffer.concat(views.flatMap((view) => [view, Buffer.alloc((4 - (view.byteLength % 4)) % 4)])).subarray(0, length),
    ),
  );
}

test('a second variant under a built-in extension name bakes with none and is refused with deflate', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-variants-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  await writeFile(input, await readFile(fontUrl));
  const output = join(root, 'Inter.font.glb');
  // A caller's baker that adds a block-compressed variant beside the built-in baker's R8 page.
  const twoVariants = {
    ...bitmapBaker,
    bake: async (request) => {
      const result = await bitmapBaker.bake(request);
      const [artifact] = result.artifacts;
      const bytes = rewriteDocument(Buffer.from(artifact.bytes), (document) => {
        const [variant] = document.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants;
        document.extensions.PMNDRS_font_bitmap.strikes[0].pages[0].variants.push({
          ...variant,
          gpuFormat: 'bc4-r-unorm',
          quality: 'quality-gated',
          requiredFeature: 'texture-compression-bc',
        });
      });
      const fingerprint = fingerprint128(bytes, fingerprintDomain.artifact);
      return { ...result, artifacts: [{ ...artifact, bytes, fingerprint }] };
    },
  };
  const bake = (compression) =>
    bakeFont({
      input,
      output,
      font: { fontFaceIndex: 0 },
      unicodeRanges: [{ start: 65, end: 67 }],
      rasters: [{ baker: twoVariants, packaging: { artifact: 'external' }, options: { strikes: [16] } }],
      compression,
    });
  await assert.rejects(bake(undefined), { name: 'NodeBakeError', reason: 'RASTER_VARIANT_COUNT' });
  await assert.rejects(readFile(output), { code: 'ENOENT' });
  await bake('none');
});

test('compression names one of three values and defaults to deflate', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-compression-option-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  await writeFile(input, await readFile(fontUrl));
  const bake = async (compression, rasters) => {
    const output = join(root, `${String(compression)}.font.glb`);
    await bakeFont({
      input,
      output,
      font: { fontFaceIndex: 0 },
      unicodeRanges: [{ start: 65, end: 67 }],
      rasters,
      compression,
    });
    return readFile(output);
  };
  const msdfRaster = [{ baker: msdfBaker, packaging: { artifact: 'embedded' }, options: { emSize: 16 } }];
  const compressed = await bake(undefined, msdfRaster);
  assert.deepEqual(await bake('deflate', msdfRaster), compressed);
  assert.notDeepEqual(await bake('none', msdfRaster), compressed);
  for (const compression of ['ktx2', 'brotli', true, false, 1, null]) {
    await assert.rejects(
      bake(compression, msdfRaster),
      (error) =>
        error.reason === 'UNKNOWN_COMPRESSION' &&
        error.message.endsWith('accepted: "deflate" (the default), "zstd" and "none" (uncompressed)'),
    );
    await assert.rejects(bakeProject({ projectRoot: root, compression }), { reason: 'UNKNOWN_COMPRESSION' });
  }
  // A bake with no raster has nothing to compress and is an ordinary bake.
  for (const rasters of [[], undefined]) {
    assert.deepEqual(await bake(undefined, rasters), await bake('none', rasters));
  }
});

test('a Node without Zstandard loads the bake entry and refuses only the zstd option', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-older-node-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'Inter-Regular.ttf');
  await writeFile(input, await readFile(fontUrl));
  const preload = join(root, 'older-node.mjs');
  // Node before 22.15 has neither function, so importing one by name would fail to link.
  await writeFile(
    preload,
    `import { registerHooks } from 'node:module';
import * as zlib from 'node:zlib';
const names = Object.keys(zlib).filter((name) => name !== 'default' && !/^zstd/u.test(name));
const older = 'data:text/javascript,' + encodeURIComponent(
  'import zlib from "node:zlib"; export const { ' + names.join() + ' } = zlib;',
);
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'node:zlib' && context.parentURL?.startsWith('file:')
      ? { url: older, shortCircuit: true }
      : next(specifier, context),
});`,
  );
  const bake = (...flags) =>
    spawnSync(
      process.execPath,
      [
        ...['--import', pathToFileURL(preload).href, fileURLToPath(new URL('../../bin/glyph.js', import.meta.url))],
        ...[
          'bake',
          '--input',
          input,
          '--output',
          join(root, 'Inter.font.glb'),
          '--unicodes',
          'U+0041',
          '--bitmap',
          '16',
        ],
        ...flags,
      ],
      { encoding: 'utf8' },
    );
  const refused = bake('--compression=zstd');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /compression "zstd" needs Node 22\.15 or newer/);
  await assert.rejects(readFile(join(root, 'Inter.font.glb')), { code: 'ENOENT' });
  const baked = bake();
  assert.equal(baked.status, 0, baked.stderr);
});
