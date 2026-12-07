import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { bitmap, glyph, GlyphInputError } from '@pmndrs/glyph';
import { bakeFont, bakeProject } from '@pmndrs/glyph/bake';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';
import { runCli } from '../../dist/node/cli.js';
import { prepareRasterSource } from '../../dist/internal/raster-source-preparation.js';

const sourceSerifPath = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/source-serif-4.005/SourceSerif4-Regular.ttf', import.meta.url),
);
const ascii = ['--unicodes', 'U+0020-007E'];

/** Bakes Source Serif 4 through the CLI with `argv`, loads it, and returns its report and a shaper. */
async function bakeSourceSerif(t, name, argv, transform = (bytes) => bytes) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, `${name}.font.glb`);
  const bake = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', sourceSerifPath, '--output', output, '--bitmap', '16', '--json', ...argv],
      bake.io,
    ),
    0,
    bake.stderr(),
  );
  const shaper = await shapeBaked(t, name, transform(new Uint8Array(await readFile(output))));
  return { output, report: JSON.parse(bake.stdout()), stderr: bake.stderr(), ...shaper };
}

/** Loads a baked font carrying the 16 ppem Bitmap raster and returns functions that shape text with it. */
async function shapeBaked(t, name, bytes) {
  await glyph.init();
  const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
  const handle = glyph.handle(
    `three:integration:layout-features:${name}`,
    defineThreeConfig({ capacity: { size: 256, policy: 'grow' } }),
  );
  t.after(() => {
    handle.dispose();
    font.dispose();
  });
  const create = (text, style = {}) => {
    const paragraph = handle.createText({ font, text, style: { fontSize: 16, ...style } });
    t.after(() => paragraph.dispose());
    return paragraph;
  };
  const glyphIds = (text, features = []) => Array.from(create(text, { features }).glyphs().glyphIds);
  return { create, glyphIds };
}

/** A project whose one `glyph.fontFace()` declares Source Serif 4 with the 16 ppem Bitmap raster. */
async function sourceSerifProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rasterPackage = join(root, 'node_modules', '@fixture', 'raster');
  await Promise.all([
    mkdir(join(root, 'src'), { recursive: true }),
    mkdir(join(root, 'public', 'fonts'), { recursive: true }),
    mkdir(rasterPackage, { recursive: true }),
  ]);
  const bitmapBaker = pathToFileURL(await realpath(new URL('../../dist/bakers/bitmap.js', import.meta.url))).href;
  await Promise.all([
    copyFile(sourceSerifPath, join(root, 'public', 'fonts', 'SourceSerif4-Regular.ttf')),
    writeFile(
      join(rasterPackage, 'package.json'),
      JSON.stringify({
        name: '@fixture/raster',
        type: 'module',
        exports: { '.': './index.js', './bakers/bitmap': { import: './baker.js' }, './package.json': './package.json' },
        pmndrs: { glyph: { bitmap: './bakers/bitmap' } },
      }),
    ),
    writeFile(join(rasterPackage, 'index.js'), 'export const bitmap = (options) => options\n'),
    writeFile(join(rasterPackage, 'baker.js'), `export { default } from ${JSON.stringify(bitmapBaker)}\n`),
    writeFile(
      join(root, 'src', 'main.ts'),
      `
        import { glyph } from '@pmndrs/glyph'
        import { bitmap } from '@fixture/raster'
        export const serif = glyph.fontFace('/fonts/SourceSerif4-Regular.ttf', { format: bitmap({ strikes: [16] }) })
      `,
    ),
  ]);
  return { root, input: join(root, 'public', 'fonts', 'SourceSerif4-Regular.ttf') };
}

/** Runs a discovery bake of `root` through the CLI into `<root>/<directory>` and returns its outcome. */
async function bakeDiscovered(root, directory, argv) {
  const io = captureIo();
  const code = await runCli(
    ['bake', '--project-root', root, '--output-root', join(root, directory), '--json', ...argv],
    io.io,
  );
  return {
    code,
    stderr: io.stderr(),
    stdout: io.stdout(),
    output: join(root, directory, 'fonts', 'SourceSerif4-Regular.font.glb'),
  };
}

function assertNotBaked(action, tag, path) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof GlyphInputError, String(error));
    assert.deepEqual(error.path, path);
    assert.equal(
      error.message,
      `feature '${tag}' was not baked into Source Serif 4; bake with --layout-features ${tag} (layoutFeatures: ['${tag}'])`,
    );
    return true;
  });
}

test('a default bake keeps the common features and refuses text that enables a dropped one', async (t) => {
  for (const [name, argv] of [
    ['full', []],
    ['ascii', ascii],
  ]) {
    const { report, create, glyphIds } = await bakeSourceSerif(t, `default-${name}`, argv);
    for (const tag of ['smcp', 'c2sc', 'onum', 'tnum', 'pnum', 'zero', 'ss01']) {
      assert.ok(report.preparation.droppedLayoutFeatures.includes(tag), `${name} drops ${tag}`);
    }
    assertNotBaked(() => create('glyph', { features: [{ tag: 'liga' }, { tag: 'smcp' }] }), 'smcp', [
      'style',
      'features',
      1,
    ]);
    // Turned off, or never in the source (Source Serif has no `swsh`): silent, as in HarfBuzz.
    assert.deepEqual(glyphIds('glyph', [{ tag: 'smcp', value: 0 }]), glyphIds('glyph'));
    assert.deepEqual(glyphIds('glyph', [{ tag: 'swsh' }]), glyphIds('glyph'));
    // The common set is kept: `fi` forms its default ligature.
    assert.equal(glyphIds('fi').length, 1, `${name} keeps liga`);
  }
});

test('a full bake and a subset bake record the same dropped features', async (t) => {
  const full = await bakeSourceSerif(t, 'same-full', []);
  const subset = await bakeSourceSerif(t, 'same-ascii', ascii);
  assert.deepEqual(full.report.preparation.droppedLayoutFeatures, subset.report.preparation.droppedLayoutFeatures);
});

test('added features shape, and features outside the selection still throw', async (t) => {
  const { glyphIds, create } = await bakeSourceSerif(t, 'added', [...ascii, '--layout-features', 'smcp,+onum']);
  const letters = glyphIds('glyph');
  const smallCaps = glyphIds('glyph', [{ tag: 'smcp' }]);
  assert.ok(
    smallCaps.every((id, index) => id !== letters[index]),
    'smcp selects small capitals',
  );
  assert.notDeepEqual(glyphIds('1170', [{ tag: 'onum' }]), glyphIds('1170'), 'onum selects old-style figures');
  assertNotBaked(() => create('1170', { features: [{ tag: 'pnum' }] }), 'pnum', ['style', 'features', 0]);
});

test("'*' keeps every feature and '-tag' drops one from it", async (t) => {
  const every = await bakeSourceSerif(t, 'every', [...ascii, '--layout-features', '*']);
  assert.equal(every.report.preparation.droppedLayoutFeatures, undefined);
  const figures = every.glyphIds('1170');
  // Source Serif's default figures are tabular lining, so `pnum`, `onum` and `zero` each select alternates.
  for (const tag of ['pnum', 'onum', 'zero']) {
    assert.notDeepEqual(every.glyphIds('1170', [{ tag }]), figures, `${tag} selects alternate figures`);
  }

  const without = await bakeSourceSerif(t, 'every-but', [...ascii, '--layout-features', '*,-ss01,-ss02']);
  assert.deepEqual(without.report.preparation.droppedLayoutFeatures, ['ss01', 'ss02']);
  assert.notDeepEqual(without.glyphIds('glyph', [{ tag: 'smcp' }]), without.glyphIds('glyph'));
  assertNotBaked(() => without.create('glyph', { features: [{ tag: 'ss02' }] }), 'ss02', ['style', 'features', 0]);
});

test("'-liga' removes standard ligatures, and enabling liga then throws", async (t) => {
  const { glyphIds, create } = await bakeSourceSerif(t, 'no-liga', [...ascii, '--layout-features', '-liga']);
  assert.equal(glyphIds('fi').length, 2);
  assertNotBaked(() => create('fi', { features: [{ tag: 'liga' }] }), 'liga', ['style', 'features', 0]);
});

test('a span style and a later update are checked where they meet the font', async (t) => {
  const { create } = await bakeSourceSerif(t, 'span', ascii);
  assertNotBaked(
    () => create({ text: 'glyph', spans: [{ start: 0, end: 5, style: { features: [{ tag: 'smcp' }] } }] }),
    'smcp',
    ['text', 'spans', 0, 'style', 'features', 0],
  );
  const paragraph = create('glyph');
  const before = Array.from(paragraph.glyphs().glyphIds);
  assertNotBaked(() => paragraph.set({ style: { features: [{ tag: 'onum' }] } }), 'onum', ['style', 'features', 0]);
  assert.deepEqual(Array.from(paragraph.glyphs().glyphIds), before, 'the refused update left the text as it was');
});

test('an artifact that records no dropped features never throws', async (t) => {
  // Artifacts written before the record existed have no `layoutFeatures`; strip it to load one.
  const { glyphIds } = await bakeSourceSerif(t, 'old', ascii, withoutLayoutFeatures);
  assert.deepEqual(glyphIds('glyph', [{ tag: 'smcp' }]), glyphIds('glyph'));
});

test('a runtime raster rebuilds the prepared source from the original and the dropped list', async (t) => {
  const original = new Uint8Array(await readFile(sourceSerifPath));
  for (const [name, argv] of [
    ['default', []],
    ['every-but', ['--layout-features', '*,-ss01']],
    ['added', ['--layout-features', 'smcp,-liga']],
  ]) {
    const { report } = await bakeSourceSerif(t, `raster-source-${name}`, argv);
    const dropped = report.preparation.droppedLayoutFeatures ?? [];
    const prepared = await prepareRasterSource(original, 0, dropped, report.preparation.fingerprint);
    assert.ok(prepared !== undefined, `${name} reproduces the prepared source`);
  }
  assert.equal(await prepareRasterSource(original, 0, ['smcp'], '0'.repeat(32)), undefined);
});

test('the up-to-date check and --check compare the selection and the dropped list', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'serif.font.glb');
  const argv = (...rest) => [
    'bake',
    '--input',
    sourceSerifPath,
    '--output',
    output,
    ...ascii,
    '--bitmap',
    '16',
    ...rest,
  ];
  assert.equal(await runCli(argv('--layout-features', '*'), captureIo().io), 0);
  const fresh = captureIo();
  assert.equal(await runCli(argv('--layout-features', '*'), fresh.io), 0);
  assert.match(fresh.stdout(), /is up to date/);
  assert.equal(await runCli(argv('--layout-features', '*', '--check'), captureIo().io), 0);

  // An ASCII subset never reaches Source Serif's Cyrillic `ss01`, so `*,-ss01` prepares the same bytes; only the
  // recorded dropped list differs, and that still makes the font stale.
  const stale = captureIo();
  assert.equal(await runCli(argv('--layout-features', '*,-ss01'), stale.io), 0);
  assert.doesNotMatch(stale.stdout(), /is up to date/);
  const check = captureIo();
  assert.equal(await runCli(argv('--layout-features', '*', '--check'), check.io), 1);
  assert.match(check.stderr(), /^STALE_OUTPUT:/);
});

test('--layout-features names the added tags the font does not have', async (t) => {
  const { report, stderr } = await bakeSourceSerif(t, 'missing', [...ascii, '--layout-features', 'swsh,smcp,zzzz']);
  assert.deepEqual(report.preparation.missingLayoutFeatures, ['swsh', 'zzzz']);
  assert.match(stderr, /does not have, ignored: swsh, zzzz/);
});

test('a default bake of a face too large to prepare keeps it as it is and says so', async (t) => {
  // Skera 0.5.1 cannot serialize the GSUB of Noto Sans CJK's whole BMP.
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-cjk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = fileURLToPath(
    new URL('../../../../benches/fixtures/fonts/noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf', import.meta.url),
  );
  const report = await bakeFont({ input, output: join(root, 'cjk.font.glb'), font: { fontFaceIndex: 0 } });
  assert.equal(report.preparation, undefined);
  assert.deepEqual(
    report.warnings.map(({ code }) => code),
    ['LAYOUT_FEATURES_KEPT'],
  );
  // Asking for a selection is a request the bake cannot satisfy, so it fails instead.
  await assert.rejects(
    bakeFont({ input, output: join(root, 'cjk-star.font.glb'), font: { fontFaceIndex: 0 }, layoutFeatures: ['*'] }),
    { name: 'FontBakeError', reason: 'SUBSETTING_FAILED' },
  );
});

test('CLI option values bake the same font as the next argument or after =', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-cli-forms-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const separate = join(root, 'separate.font.glb');
  const inline = join(root, 'inline.font.glb');
  // `-liga,tnum` starts with a dash, so it must not be read as the next option in either form.
  const forms = [
    [
      separate,
      [
        '--input',
        sourceSerifPath,
        '--output',
        separate,
        '--unicodes',
        'U+0020-007E',
        '--layout-features',
        '-liga,tnum',
      ],
    ],
    [
      inline,
      [`--input=${sourceSerifPath}`, `--output=${inline}`, '--unicodes=U+0020-007E', '--layout-features=-liga,tnum'],
    ],
  ];
  const reports = [];
  for (const [output, argv] of forms) {
    const io = captureIo();
    assert.equal(await runCli(['bake', ...argv, '--bitmap=16', '--json'], io.io), 0, io.stderr());
    reports.push(JSON.parse(io.stdout()));
    assert.ok((await readFile(output)).byteLength > 0);
  }
  assert.ok(reports[0].preparation.droppedLayoutFeatures.includes('liga'), '-liga removed the feature');
  assert.ok(!reports[0].preparation.droppedLayoutFeatures.includes('tnum'), 'tnum kept the feature');
  assert.deepEqual(reports[1].preparation, reports[0].preparation);
  assert.deepEqual(await readFile(inline), await readFile(separate));

  for (const [argv, message] of [
    [['--input=', '--bitmap', '16'], /^--input requires a value/],
    [['--input', sourceSerifPath, '--unicodes='], /^--unicodes requires a value/],
    [['--input', sourceSerifPath, '--layout-features', '--bitmap', '16'], /^--layout-features requires a value/],
    [['--input', sourceSerifPath, '--json=yes'], /^--json does not take a value/],
    [['--input', sourceSerifPath, '--msdf=em-size=32,bogus=1'], /^Unknown --msdf setting: bogus/],
    [['--input', sourceSerifPath, '--input-file=x'], /^Unknown argument: --input-file/],
  ]) {
    const io = captureIo();
    assert.equal(await runCli(['bake', ...argv], io.io), 2, argv.join(' '));
    assert.match(io.stderr(), message);
  }
});

test('malformed, contradictory and shaping-floor selections are input errors', async (t) => {
  for (const [value, message] of [
    ['smcpx', /--layout-features token 0 must be '\*', or a four-character OpenType tag .*; got "smcpx"\n/],
    ['', /--layout-features token 0 must be/],
    ['smcp,', /--layout-features token 1 must be/],
    ['smcp,*', /--layout-features token 1: '\*' must be the first token/],
    ['smcp,-smcp', /--layout-features adds and removes 'smcp'/],
  ]) {
    const io = captureIo();
    assert.equal(
      await runCli(['bake', '--input', sourceSerifPath, '--layout-features', value, '--bitmap', '16'], io.io),
      2,
      value,
    );
    assert.match(io.stderr(), message);
  }
  const repeated = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--input', sourceSerifPath, '--layout-features', 'smcp', '--layout-features', 'tnum', '--bitmap', '16'],
      repeated.io,
    ),
    2,
  );
  assert.match(repeated.stderr(), /may be provided only once/);

  await assert.rejects(
    bakeFont({
      input: sourceSerifPath,
      output: '/nonexistent/x.font.glb',
      font: { fontFaceIndex: 0 },
      layoutFeatures: ['smcp1'],
    }),
    { name: 'TypeError', message: /^layoutFeatures token 0 must be .*; got "smcp1"$/ },
  );
  // A rejected token is named by option and position whatever it is: a string quoted and cut short, anything else
  // by its type alone. Checked through bakeProject, which validates before it reads the (empty) project.
  const empty = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-tokens-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const circular = {};
  circular.self = circular;
  const expected =
    "layoutFeatures token 1 must be '*', or a four-character OpenType tag with an optional + or -, such as 'smcp' or '-liga'; got ";
  for (const [token, described] of [
    [10n, 'a bigint'],
    [circular, 'an object'],
    [{ tag: 'smcp' }, 'an object'],
    [undefined, 'undefined'],
    [Symbol('smcp'), 'a symbol'],
    [null, 'null'],
    [['smcp'], 'an array'],
    ['x'.repeat(5_000_000), `"${'x'.repeat(32)}"... (5000000 characters)`],
    ['"\n', '"\\"\\n"'],
  ]) {
    await assert.rejects(bakeProject({ projectRoot: empty, layoutFeatures: ['smcp', token] }), {
      name: 'TypeError',
      message: `${expected}${described}`,
    });
  }
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-floor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const floor = captureIo();
  assert.equal(
    await runCli(
      [
        'bake',
        '--input',
        sourceSerifPath,
        '--output',
        join(root, 'x.font.glb'),
        '--layout-features',
        '-mark',
        '--bitmap',
        '16',
      ],
      floor.io,
    ),
    1,
  );
  assert.equal(
    floor.stderr(),
    "INVALID_SELECTION: layout feature 'mark' is required for correct script shaping and cannot be removed\n",
    'a FontBakeError prints as one REASON: message line, without a stack',
  );
});

test('a discovery bake keeps the layout features it names, and drops them when it names none', async (t) => {
  const { root, input } = await sourceSerifProject(t);

  const unnamed = await bakeDiscovered(root, 'unnamed', []);
  assert.equal(unnamed.code, 0, unnamed.stderr);
  assert.equal(unnamed.stderr, '');
  const dropped = await shapeBaked(t, 'discovery-unnamed', new Uint8Array(await readFile(unnamed.output)));
  assertNotBaked(() => dropped.create('glyph', { features: [{ tag: 'smcp' }] }), 'smcp', ['style', 'features', 0]);

  // Source Serif has no `swsh`: reported and ignored, as a direct bake does, and the bake still succeeds.
  const named = await bakeDiscovered(root, 'named', ['--layout-features', 'smcp,swsh']);
  assert.equal(named.code, 0, named.stderr);
  assert.equal(named.stderr, `--layout-features the font does not have, ignored: swsh (${named.output})\n`);
  const [report] = JSON.parse(named.stdout).fonts;
  assert.deepEqual(report.preparation.missingLayoutFeatures, ['swsh']);
  assert.ok(!report.preparation.droppedLayoutFeatures.includes('smcp'));
  assert.ok(report.preparation.droppedLayoutFeatures.includes('onum'), 'a feature the bake did not name is dropped');
  const kept = await shapeBaked(t, 'discovery-named', new Uint8Array(await readFile(named.output)));
  const letters = kept.glyphIds('glyph');
  assert.ok(
    kept.glyphIds('glyph', [{ tag: 'smcp' }]).every((id, index) => id !== letters[index]),
    'smcp selects small capitals',
  );
  assertNotBaked(() => kept.create('1170', { features: [{ tag: 'onum' }] }), 'onum', ['style', 'features', 0]);

  // bakeProject takes the same tokens and writes the same font.
  const programmatic = await bakeProject({
    projectRoot: root,
    outputRoot: join(root, 'programmatic'),
    layoutFeatures: ['smcp', 'swsh'],
  });
  assert.deepEqual(programmatic.fonts[0].preparation, report.preparation);
  assert.deepEqual(
    await readFile(join(root, 'programmatic', 'fonts', 'SourceSerif4-Regular.font.glb')),
    await readFile(named.output),
  );

  // A discovered font is the font a direct bake of the same request writes, so the direct --check verifies it and
  // reports one baked with other features as stale.
  const check = async (argv) => {
    const io = captureIo();
    const code = await runCli(
      ['bake', '--input', input, '--output', named.output, '--bitmap', '16', '--check', ...argv],
      io.io,
    );
    return { code, stderr: io.stderr() };
  };
  assert.deepEqual(await check(['--layout-features', 'smcp,swsh']), {
    code: 0,
    stderr: '--layout-features the font does not have, ignored: swsh\n',
  });
  assert.deepEqual(await check([]), {
    code: 1,
    stderr: `STALE_OUTPUT: baked font is not byte-identical to the requested output (${named.output})\n`,
  });
  assert.deepEqual(await check(['--layout-features', 'smcp,onum']), {
    code: 1,
    stderr: `STALE_OUTPUT: baked font is not byte-identical to the requested output (${named.output})\n`,
  });
});

test('a discovery bake refuses malformed and shaping-floor selections before it writes a font', async (t) => {
  const { root } = await sourceSerifProject(t);
  const output = join(root, 'refused', 'fonts', 'SourceSerif4-Regular.font.glb');

  const malformed = await bakeDiscovered(root, 'refused', ['--layout-features', 'smcp,tnumx']);
  assert.equal(malformed.code, 2);
  assert.match(
    malformed.stderr,
    /^--layout-features token 1 must be '\*', or a four-character OpenType tag .*; got "tnumx"\n/,
  );
  await assert.rejects(
    bakeProject({ projectRoot: root, outputRoot: join(root, 'refused'), layoutFeatures: ['smcp', 'tnumx'] }),
    { name: 'TypeError', message: /^layoutFeatures token 1 must be .*; got "tnumx"$/ },
  );

  const floor = await bakeDiscovered(root, 'refused', ['--layout-features', '-mark']);
  assert.equal(floor.code, 1);
  assert.equal(
    floor.stderr,
    "INVALID_SELECTION: layout feature 'mark' is required for correct script shaping and cannot be removed\n",
  );
  await assert.rejects(readFile(output), { code: 'ENOENT' });

  // Every other direct font option still belongs to a direct bake.
  const mixed = await bakeDiscovered(root, 'refused', ['--layout-features', 'smcp', '--unicodes', 'U+0041']);
  assert.equal(mixed.code, 2);
  assert.match(mixed.stderr, /^direct font options cannot be mixed with project discovery\n/);
});

test('layout feature tokens are refused before discovery, whatever the project declares', async (t) => {
  const empty = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-none-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const floor = captureIo();
  assert.equal(await runCli(['bake', '--project-root', empty, '--layout-features', '-mark'], floor.io), 1);
  assert.equal(
    floor.stderr(),
    "INVALID_SELECTION: layout feature 'mark' is required for correct script shaping and cannot be removed\n",
  );
  assert.equal(floor.stdout(), '');
  await assert.rejects(bakeProject({ projectRoot: empty, layoutFeatures: ['-mark'] }), {
    name: 'FontBakeError',
    reason: 'INVALID_SELECTION',
  });
  await assert.rejects(bakeProject({ projectRoot: empty, layoutFeatures: ['smcp', 'tnumx'] }), {
    name: 'TypeError',
    message: /^layoutFeatures token 1 must be .*; got "tnumx"$/,
  });
  // Tokens a font could have are accepted: with no font declared, the bake writes nothing.
  assert.deepEqual((await bakeProject({ projectRoot: empty, layoutFeatures: ['smcp', '-liga'] })).fonts, []);
});

/** Rewrites a GLB's JSON chunk without `PMNDRS_font.layoutFeatures`, as an artifact from before the record. */
function withoutLayoutFeatures(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const document = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  assert.ok(document.extensions.PMNDRS_font.layoutFeatures !== undefined, 'the bake recorded dropped features');
  delete document.extensions.PMNDRS_font.layoutFeatures;
  const json = new TextEncoder().encode(JSON.stringify(document));
  const paddedJson = Math.ceil(json.length / 4) * 4;
  const binary = bytes.subarray(20 + jsonLength);
  const output = new Uint8Array(20 + paddedJson + binary.length);
  const out = new DataView(output.buffer);
  output.set(bytes.subarray(0, 12));
  out.setUint32(8, output.length, true);
  out.setUint32(12, paddedJson, true);
  out.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + paddedJson);
  output.set(json, 20);
  output.set(binary, 20 + paddedJson);
  return output;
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
