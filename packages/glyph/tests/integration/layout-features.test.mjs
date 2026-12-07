import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { bitmap, glyph, GlyphInputError } from '@pmndrs/glyph';
import { bakeFont, bakeProject, fontIsUpToDate } from '@pmndrs/glyph/bake';
import bitmapBaker from '@pmndrs/glyph/bakers/bitmap';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';
import { runCli } from '../../dist/node/cli.js';
import { resolveRasterBakePlan } from '../../dist/internal/raster-bake-plan.js';
import { prepareRasterSource } from '../../dist/internal/raster-source-preparation.js';

const sourceSerifPath = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/source-serif-4.005/SourceSerif4-Regular.ttf', import.meta.url),
);
const interPath = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf', import.meta.url),
);
// Skera 0.5.1 cannot serialize the GSUB of Noto Sans CJK's whole BMP, so this face cannot be subset.
const notoSansCjkPath = fileURLToPath(
  new URL('../../../../benches/fixtures/fonts/noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf', import.meta.url),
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

/**
 * A project with one `glyph.fontFace()` declaration, carrying one Bitmap strike, for each of `fonts`: a
 * `[file name, source]` pair whose source is a font path to copy or the bytes to write.
 */
async function fontProject(t, fonts, strike = 16) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-project-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rasterPackage = join(root, 'node_modules', '@fixture', 'raster');
  await Promise.all([
    mkdir(join(root, 'src'), { recursive: true }),
    mkdir(join(root, 'public', 'fonts'), { recursive: true }),
    mkdir(rasterPackage, { recursive: true }),
  ]);
  const bitmapBakerUrl = pathToFileURL(await realpath(new URL('../../dist/bakers/bitmap.js', import.meta.url))).href;
  await Promise.all([
    ...fonts.map(([name, source]) =>
      typeof source === 'string'
        ? copyFile(source, join(root, 'public', 'fonts', name))
        : writeFile(join(root, 'public', 'fonts', name), source),
    ),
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
    writeFile(join(rasterPackage, 'baker.js'), `export { default } from ${JSON.stringify(bitmapBakerUrl)}\n`),
    writeFile(
      join(root, 'src', 'main.ts'),
      [
        "import { glyph } from '@pmndrs/glyph'",
        "import { bitmap } from '@fixture/raster'",
        ...fonts.map(
          ([name], index) =>
            `export const font${index} = glyph.fontFace('/fonts/${name}', { format: bitmap({ strikes: [${strike}] }) })`,
        ),
        '',
      ].join('\n'),
    ),
  ]);
  return {
    root,
    /** The source font `name` was written to. */
    input: (name) => join(root, 'public', 'fonts', name),
    /** The font a discovery bake into `<root>/<directory>` writes for `name`. */
    output: (directory, name) => join(root, directory, 'fonts', name.replace(/\.[a-z]+$/u, '.font.glb')),
  };
}

/** A project whose one `glyph.fontFace()` declares Source Serif 4 with the 16 ppem Bitmap raster. */
async function sourceSerifProject(t) {
  const project = await fontProject(t, [['SourceSerif4-Regular.ttf', sourceSerifPath]]);
  return { root: project.root, input: project.input('SourceSerif4-Regular.ttf') };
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
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-cjk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = notoSansCjkPath;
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

  // fontIsUpToDate() agrees: fresh for the tokens the discovery bake was given, stale for none or for others.
  const plan = await resolveRasterBakePlan({
    baker: bitmapBaker,
    packaging: { artifact: 'embedded' },
    options: { strikes: [16] },
  });
  const freshness = (layoutFeatures) =>
    fontIsUpToDate({
      output: named.output,
      input,
      fontFaceIndex: 0,
      ...(layoutFeatures === undefined ? {} : { layoutFeatures }),
      rasters: [{ rasterKey: plan.rasterKey, kind: plan.baker.kind, version: plan.baker.version }],
      split: false,
    });
  assert.deepEqual(await freshness(['smcp', 'swsh']), {
    fresh: true,
    reason: 'every requested raster is already baked from this exact source',
  });
  for (const other of [undefined, ['smcp', 'onum']]) {
    assert.deepEqual(await freshness(other), {
      fresh: false,
      reason: 'the source font, face, unicode ranges, or layout features changed',
    });
  }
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

test('a discovery bake reports each font it wrote by its output, after the report on stdout', async (t) => {
  const serif = 'SourceSerif4-Regular.ttf';
  const inter = 'Inter-Regular.ttf';
  const project = await fontProject(t, [
    [serif, sourceSerifPath],
    [inter, interPath],
  ]);
  const io = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--project-root', project.root, '--output-root', 'baked', '--layout-features', 'smcp,swsh,tnum'],
      io.io,
    ),
    0,
    io.stderr(),
  );
  // Inter has neither `smcp` nor `swsh`; Source Serif lacks only `swsh`. Fonts bake in source-path order.
  assert.equal(
    io.stderr(),
    `--layout-features the font does not have, ignored: smcp, swsh (${project.output('baked', inter)})\n` +
      `--layout-features the font does not have, ignored: swsh (${project.output('baked', serif)})\n`,
  );
  const lines = io.stdout().split('\n');
  assert.deepEqual(lines.slice(0, 2), [
    `/fonts/${serif} -> ${project.output('baked', serif)}`,
    `/fonts/${inter} -> ${project.output('baked', inter)}`,
  ]);
  assert.match(lines[2], /^Baked 2 fonts in \d+\.\d\d ms\.$/);
  assert.deepEqual(lines.slice(3), ['']);
  // As in a direct bake, the notices follow the report.
  assert.deepEqual(io.streams(), ['stdout', 'stdout', 'stdout', 'stderr', 'stderr']);

  // The tokens are refused before discovery, so no font of the project is written, not even the first.
  for (const [value, code, message] of [
    ['smcp,tnumx', 2, /^--layout-features token 1 must be .*; got "tnumx"\n/],
    ['-mark', 1, /^INVALID_SELECTION: layout feature 'mark' is required .* cannot be removed\n$/],
  ]) {
    const refused = captureIo();
    assert.equal(
      await runCli(
        ['bake', '--project-root', project.root, '--output-root', 'refused', '--layout-features', value],
        refused.io,
      ),
      code,
    );
    assert.match(refused.stderr(), message);
    assert.equal(refused.stdout(), '');
    await assert.rejects(readdir(join(project.root, 'refused')), { code: 'ENOENT' });
  }
});

test('a discovery bake names the font that fails and still reports the fonts it wrote', async (t) => {
  const serif = 'SourceSerif4-Regular.ttf';
  const broken = 'Unreadable.ttf';
  const project = await fontProject(t, [
    [serif, sourceSerifPath],
    [broken, new Uint8Array(64)],
  ]);
  const io = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--project-root', project.root, '--output-root', 'baked', '--json', '--layout-features', 'swsh'],
      io.io,
    ),
    1,
  );
  assert.equal(io.stdout(), '');
  const [ignored, failure, ...rest] = io.stderr().split('\n');
  assert.equal(
    ignored,
    `--layout-features the font does not have, ignored: swsh (${project.output('baked', serif)})`,
    'the font written before the failure is still reported',
  );
  assert.match(failure, /^INVALID_FONT: failed to parse font face 0: /);
  assert.ok(failure.endsWith(` (${project.input(broken)})`), failure);
  assert.deepEqual(rest, ['']);
  assert.ok((await readFile(project.output('baked', serif))).byteLength > 0);

  await assert.rejects(bakeProject({ projectRoot: project.root, outputRoot: 'programmatic' }), {
    name: 'FontBakeError',
    code: 'bake-failed',
    reason: 'INVALID_FONT',
    path: project.input(broken),
  });
});

test('a discovery bake keeps a face it cannot subset whole, with every feature, and says so', async (t) => {
  const serif = 'SourceSerif4-Regular.ttf';
  const cjk = 'NotoSansCJKjp-Regular.otf';
  // The smallest strike: the whole face has 65,535 glyphs to rasterize, and this test is not about the raster.
  const project = await fontProject(
    t,
    [
      [serif, sourceSerifPath],
      [cjk, notoSansCjkPath],
    ],
    1,
  );
  const io = captureIo();
  assert.equal(
    await runCli(
      ['bake', '--project-root', project.root, '--output-root', 'baked', '--json', '--layout-features', 'smcp,-liga'],
      io.io,
    ),
    0,
    io.stderr(),
  );
  const kept = `; the bake keeps every layout feature and glyph of this font instead of the selection smcp,-liga (${project.output('baked', cjk)})\n`;
  assert.ok(io.stderr().startsWith('LAYOUT_FEATURES_KEPT: '), io.stderr());
  assert.ok(io.stderr().endsWith(kept), io.stderr());
  assert.equal(io.stderr().split('\n').length, 2, 'one notice, for the one font kept whole');
  const fonts = JSON.parse(io.stdout()).fonts;
  const [whole, subset] = fonts;
  assert.equal(whole.execution.outputs[0].file, project.output('baked', cjk));
  assert.equal(whole.preparation, undefined);
  assert.deepEqual(
    whole.warnings.map(({ code }) => code),
    ['LAYOUT_FEATURES_KEPT'],
  );
  // The other font of the project still has the selection it was given.
  assert.equal(subset.warnings, undefined);
  assert.ok(!subset.preparation.droppedLayoutFeatures.includes('smcp'));
  assert.ok(subset.preparation.droppedLayoutFeatures.includes('liga'));

  // The whole face is the font an unnamed bake of it writes: it records no dropped feature.
  const unnamed = join(project.root, 'unnamed.font.glb');
  await bakeFont({
    input: project.input(cjk),
    output: unnamed,
    font: { fontFaceIndex: 0 },
    rasters: [{ baker: bitmapBaker, packaging: { artifact: 'embedded' }, options: { strikes: [1] } }],
  });
  assert.deepEqual(await readFile(project.output('baked', cjk)), await readFile(unnamed));
});

test('a bare --layout-features is a discovery bake of the current directory', async (t) => {
  const { root, input } = await sourceSerifProject(t);
  const empty = await realpath(await mkdtemp(join(tmpdir(), 'pmndrs-glyph-layout-features-empty-')));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const bakeIn = async (directory, argv) => {
    const io = captureIo();
    const previous = process.cwd();
    process.chdir(directory);
    try {
      return { code: await runCli(['bake', ...argv], io.io), stdout: io.stdout(), stderr: io.stderr() };
    } finally {
      process.chdir(previous);
    }
  };

  // With no --output-root the font is written beside its source.
  const output = input.replace(/\.ttf$/u, '.font.glb');
  const baked = await bakeIn(root, ['--layout-features', 'tnum']);
  assert.equal(baked.code, 0, baked.stderr);
  assert.equal(baked.stderr, '');
  const [mapping, total, ...rest] = baked.stdout.split('\n');
  assert.equal(mapping, `/fonts/SourceSerif4-Regular.ttf -> ${output}`);
  assert.match(total, /^Baked 1 font in \d+\.\d\d ms\.$/);
  assert.deepEqual(rest, ['']);
  const shaper = await shapeBaked(t, 'discovery-bare', new Uint8Array(await readFile(output)));
  assert.equal(shaper.glyphIds('1170', [{ tag: 'tnum' }]).length, 4, 'tnum was baked, so text may enable it');
  assertNotBaked(() => shaper.create('1170', { features: [{ tag: 'onum' }] }), 'onum', ['style', 'features', 0]);

  // The same command where discovery finds nothing bakes nothing, and says the features applied to no font.
  // So does a project whose every declaration already names a baked font.
  const prebaked = await fontProject(t, [['Baked.font.glb', new Uint8Array(0)]]);
  for (const directory of [empty, prebaked.root]) {
    const none = await bakeIn(directory, ['--layout-features', 'tnum']);
    assert.equal(none.code, 0);
    assert.match(none.stdout, /^Baked 0 fonts in 0\.00 ms\.\n$/);
    assert.equal(
      none.stderr,
      '--layout-features applied to no font: discovery found no font to bake; pass --input to bake one font directly\n',
    );
  }
  const unflagged = await bakeIn(empty, []);
  assert.deepEqual({ code: unflagged.code, stderr: unflagged.stderr }, { code: 0, stderr: '' });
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

test('glyph bake --help shows --layout-features for both modes', async () => {
  const io = captureIo();
  assert.equal(await runCli(['bake', '--help'], io.io), 0);
  const help = io.stdout();
  assert.ok(help.includes('\n  glyph bake [discovery options] [--layout-features <tokens>]\n'), help);
  assert.ok(help.includes('Layout feature option (direct and discovery):'));
  assert.ok(help.includes('A direct bake takes it with or without --unicodes\n'));
  assert.ok(!help.includes('comma-separated, with or without --unicodes'));
  assert.ok(help.includes('glyph bake --project-root . --layout-features tnum,zero\n'));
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
  const streams = [];
  return {
    io: {
      stdout: { write: (value) => void (output.push(value), streams.push('stdout')) },
      stderr: { write: (value) => void (errors.push(value), streams.push('stderr')) },
    },
    stdout: () => output.join(''),
    stderr: () => errors.join(''),
    /** The stream of each write, in the order the writes were made. */
    streams: () => streams,
  };
}
