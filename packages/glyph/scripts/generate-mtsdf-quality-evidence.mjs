/* @workflow { "name": "glyph:mtsdf-quality:generate", "summary": "Regenerate the MTSDF quality evidence: reconstructed-coverage error on sample glyphs, and the fill corpus ceilings, which may only go down.", "requirements": "Stable Rust and the authenticated font fixtures.", "writes": "Checked-in MTSDF reconstruction quality evidence and fill corpus ceilings.", "args": [] } */
/* @workflow { "name": "glyph:mtsdf-quality:check", "summary": "Verify reconstructed MTSDF coverage against checked-in quality evidence, and every corpus font's glyphs against the fill of their outlines.", "requirements": "Stable Rust and the authenticated font fixtures.", "writes": "Nothing.", "args": ["--check"] } */

// The native msdfgen oracle answers "does the kernel agree with msdfgen". It cannot answer "is the
// glyph the shader reconstructs actually the glyph": a faithfully reproduced artifact is still an
// artifact, and the oracle corpus is framed with a distance range five times wider relative to its
// texels than production, so error correction barely engages there. This workflow closes that gap
// by reconstructing coverage exactly as `tsl/msdf-shader.ts` does and comparing it against an
// independent scanline rasterization of the same outline.

import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
const workspaceDirectory = resolve(packageDirectory, '../..');
const manifestPath = resolve(packageDirectory, 'rust/mtsdf-admission/evidence/reconstruction-quality-v0.json');
const fillManifestPath = resolve(packageDirectory, 'rust/mtsdf-admission/evidence/fill-corpus-v0.json');
const cargoManifest = resolve(packageDirectory, 'rust/mtsdf-admission/Cargo.toml');
const checkOnly = process.argv.includes('--check');

if (checkOnly) {
  execFileSync(
    'cargo',
    ['test', '--manifest-path', cargoManifest, '--features', 'full-font-evidence', '--lib', '--locked'],
    {
      cwd: workspaceDirectory,
      stdio: 'inherit',
    },
  );
}

const EM_SIZE = 64;
const PIXEL_RANGE = 8;
const ZOOM = 8;

/** Covers right-angle, diagonal, and pinch-point failure modes; `o` is the no-correction control. */
const CORPUS = [
  { font: 'inter-v4.1/Inter-Regular.ttf', characters: 'IHnoMA48&' },
  { font: 'source-serif-4.005/SourceSerif4-Regular.ttf', characters: 'AMweg8' },
  { font: 'dancing-script-3.000/DancingScript-Regular.otf', characters: 'AMweg8' },
  {
    font: 'font-awesome-free-6.7.2/fa-solid-900.ttf',
    // Private Use Area icons: home, user, star, bolt, book.
    characters: [0xf015, 0xf007, 0xf005, 0xf0e7, 0xf02d].map((point) => String.fromCodePoint(point)).join(''),
  },
];

/** Per-glyph ceiling on samples whose reconstructed coverage misses the reference by over a quarter. */
const SAMPLES_OVER_QUARTER_TOLERANCE = 1.35;

/**
 * Every glyph of these fonts, and the package's synthetic outlines, is generated as the baker
 * frames it and measured against the non-zero winding fill of its outline. The stored numbers are
 * ceilings: a check fails when a font measures above any of them, and generating refuses to raise
 * one, so the corpus can only get better.
 */
const FILL_CORPUS = [
  'inter-v4.1/Inter-Regular.ttf',
  'source-serif-4.005/SourceSerif4-Regular.ttf',
  'amiri-1.002/Amiri-Regular.ttf',
  'noto-sans-devanagari/NotoSansDevanagari.ttf',
  'dot-gothic-16/DotGothic16-Regular.ttf',
  'fredoka-issue-216/Fredoka-Regular.ttf',
  'font-awesome-free-6.7.2/fa-solid-900.ttf',
  'dancing-script-3.000/DancingScript-Regular.otf',
  'noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf',
];
const FILL_CEILINGS = [
  'defectiveGlyphs',
  'areaTexels',
  'maxExtentTexels',
  'alphaDefectiveGlyphs',
  'alphaAreaTexels',
  'alphaMaxExtentTexels',
  'distanceDefectiveGlyphs',
  'maxDistanceErrorTexels',
  'clippedGlyphs',
  'rejectedGlyphs',
  // Fill the reconstruction lost outright: strokes thinner than the field's texels can hold.
  'lostGlyphs',
  'lostAreaTexels',
  'lostMaxExtentTexels',
  // Glyphs the baker's thin-feature warning names.
  'thinGlyphs',
  // Glyphs whose overlap the generator could not follow, baked from the outline as drawn.
  'untracedGlyphs',
];

await verifyFillCorpus();

const measured = measureCorpus();
const evidence = {
  schemaVersion: 0,
  kind: 'mtsdf-reconstruction-quality',
  reference: {
    method: 'independent scanline rasterization of the same outline',
    exactInX: true,
    subsamplesPerRow: 16,
    chordsPerCurve: 64,
  },
  framing: { emSize: EM_SIZE, pixelRange: PIXEL_RANGE, zoom: ZOOM },
  tolerance: { samplesOverQuarterRatio: SAMPLES_OVER_QUARTER_TOLERANCE },
  cases: measured,
};
const serialized = `${JSON.stringify(evidence, null, 2)}\n`;

if (checkOnly) {
  const expected = JSON.parse(await readFile(manifestPath, 'utf8'));
  const baseline = new Map(expected.cases.map((entry) => [`${entry.font}:${entry.character}`, entry]));
  const regressions = [];
  for (const entry of measured) {
    const previous = baseline.get(`${entry.font}:${entry.character}`);
    if (!previous) {
      regressions.push(`${entry.font} ${entry.character} is not in the checked-in evidence`);
      continue;
    }
    // An absolute floor keeps a glyph that is already near zero from failing on a single sample.
    const ceiling = Math.max(4, Math.ceil(previous.samplesOverQuarter * SAMPLES_OVER_QUARTER_TOLERANCE));
    if (entry.samplesOverQuarter > ceiling) {
      regressions.push(
        `${entry.font} ${entry.character}: ${entry.samplesOverQuarter} samples over a quarter, ceiling ${ceiling}`,
      );
    }
  }
  if (regressions.length > 0) {
    throw new Error(`MTSDF reconstruction quality regressed:\n  ${regressions.join('\n  ')}`);
  }
} else {
  await writeFile(manifestPath, serialized);
}

process.stdout.write(
  `${measured
    .map(
      (entry) =>
        `${entry.font} ${entry.character}: mean ${entry.meanAbsoluteError.toFixed(5)}, max ${entry.maximumAbsoluteError.toFixed(3)}, over-quarter ${entry.samplesOverQuarter}`,
    )
    .join('\n')}\n`,
);

async function verifyFillCorpus() {
  const fonts = measureFillCorpus();
  const stored = await readFillCeilings();
  const ceilings = new Map(stored.map((entry) => [entry.font, entry]));
  const raised = [];
  for (const font of fonts) {
    const ceiling = ceilings.get(font.font);
    if (!ceiling) {
      if (checkOnly) raised.push(`${font.font} has no checked-in ceiling`);
      continue;
    }
    // A corpus that gains outlines is recorded again; its ceilings still may not rise.
    if (checkOnly && font.glyphs !== ceiling.glyphs) {
      raised.push(`${font.font}: ${font.glyphs} glyphs, recorded ${ceiling.glyphs}`);
    }
    for (const field of FILL_CEILINGS) {
      // A column that failed to parse fails, and so does one the stored ceilings lack when checking;
      // recording is how a new column gets its first ceiling.
      const recorded = field in ceiling;
      if (!Number.isFinite(font[field]) || (recorded ? !(font[field] <= ceiling[field]) : checkOnly)) {
        raised.push(`${font.font}: ${field} ${font[field]}, ceiling ${ceiling[field]}`);
      }
    }
  }
  if (raised.length > 0) {
    throw new Error(`MTSDF fill corpus is above its ceilings:\n  ${raised.join('\n  ')}`);
  }
  if (!checkOnly) {
    const record = {
      schemaVersion: 0,
      kind: 'mtsdf-fill-corpus-ceilings',
      authority: {
        method: 'non-zero winding fill of each glyph outline, flattened independently of the kernel',
        signToleranceTexels: 0.5,
        featureToleranceTexels: 0.5,
        distanceToleranceTexels: 0.05,
      },
      framing: { emSize: EM_SIZE, pixelRange: PIXEL_RANGE },
      fonts,
    };
    await writeFile(fillManifestPath, `${JSON.stringify(record, null, 2)}\n`);
  }
  process.stdout.write(
    `${fonts
      .map(
        (font) =>
          `${font.font}: ${font.glyphs} glyphs, ${font.defectiveGlyphs} defective (${font.areaTexels} texels², extent ${font.maxExtentTexels}), ${font.distanceDefectiveGlyphs} with distance error (max ${font.maxDistanceErrorTexels} texels), ${font.clippedGlyphs} clipped, ${font.lostGlyphs} losing thin features (${font.lostAreaTexels} texels², extent ${font.lostMaxExtentTexels}), ${font.thinGlyphs} the baker warns about, ${font.untracedGlyphs} not traced`,
      )
      .join('\n')}\n`,
  );
}

async function readFillCeilings() {
  try {
    return JSON.parse(await readFile(fillManifestPath, 'utf8')).fonts;
  } catch (error) {
    if (!checkOnly && error && typeof error === 'object' && error.code === 'ENOENT') return [];
    throw error;
  }
}

function measureFillCorpus() {
  const fontsDirectory = resolve(workspaceDirectory, 'benches/fixtures/fonts');
  const output = execFileSync(
    'cargo',
    [
      'run',
      '--release',
      '--manifest-path',
      cargoManifest,
      '--bin',
      'measure-mtsdf-fill',
      '--features',
      'full-font-evidence',
      '--locked',
      '--quiet',
      '--',
      '--threads',
      '2',
      '--synthetic',
      ...FILL_CORPUS.map((font) => resolve(fontsDirectory, font)),
    ],
    { cwd: workspaceDirectory, encoding: 'utf8', maxBuffer: 8_000_000 },
  );
  const [header, ...rows] = output.trim().split('\n');
  const [, ...fields] = header.split('\t');
  return rows.map((row, index) => {
    const [, ...values] = row.split('\t');
    return {
      font: index === 0 ? 'synthetic' : FILL_CORPUS[index - 1],
      ...Object.fromEntries(fields.map((field, column) => [field, Number(values[column])])),
    };
  });
}

function measureCorpus() {
  const cases = [];
  for (const { font, characters } of CORPUS) {
    const output = execFileSync(
      'cargo',
      [
        'run',
        '--release',
        '--manifest-path',
        cargoManifest,
        '--bin',
        'measure-mtsdf-quality',
        '--features',
        'full-font-evidence',
        '--locked',
        '--quiet',
        '--',
        resolve(workspaceDirectory, 'benches/fixtures/fonts', font),
        '--em-size',
        String(EM_SIZE),
        '--pixel-range',
        String(PIXEL_RANGE),
        '--zoom',
        String(ZOOM),
        '--chars',
        characters,
      ],
      { cwd: workspaceDirectory, encoding: 'utf8', maxBuffer: 8_000_000 },
    );
    const [, ...rows] = output.trim().split('\n');
    for (const row of rows) {
      const [character, glyph, width, height, mean, maximum, worstX, worstY, overQuarter, overHalf] = row.split('\t');
      cases.push({
        font,
        character,
        glyph: Number(glyph),
        width: Number(width),
        height: Number(height),
        meanAbsoluteError: Number(mean),
        maximumAbsoluteError: Number(maximum),
        worstX: Number(worstX),
        worstY: Number(worstY),
        samplesOverQuarter: Number(overQuarter),
        samplesOverHalf: Number(overHalf),
      });
    }
  }
  return cases;
}
