/* @workflow { "name": "glyph:mtsdf-oracle:generate", "summary": "Regenerate the MTSDF oracle evidence: ground-truth agreement with each outline's fill, and the msdfgen similarity report.", "requirements": "Stable Rust. CMake and a C++ compiler only when a case has no stored msdfgen output, or with --native.", "writes": "Checked-in MTSDF oracle evidence.", "args": [] } */
/* @workflow { "name": "glyph:mtsdf-oracle:check", "summary": "Verify the production MTSDF kernel against the fill of every oracle outline and the checked-in evidence.", "requirements": "Stable Rust and the checked-in oracle evidence.", "writes": "Nothing.", "args": ["--check"] } */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
const workspaceDirectory = resolve(packageDirectory, '../..');
const manifestPath = resolve(packageDirectory, 'rust/mtsdf-admission/evidence/native-oracle-v0.json');
const cargoManifest = resolve(packageDirectory, 'rust/mtsdf-admission/Cargo.toml');
const provisioner = resolve(packageDirectory, 'scripts/provision-msdfgen-oracle.mjs');
const checkOnly = process.argv.includes('--check');
const rerunNative = process.argv.includes('--native');

// The authority is the outline's own non-zero winding fill, measured in Rust by
// `mtsdf-admission/src/ground_truth.rs`. msdfgen is kept as a similarity report on the outlines
// that neither cross themselves nor overlap; on the others it draws the strands inside the fill,
// which is the defect this kernel removes, so there is nothing to agree with.
const SIGN_TOLERANCE_TEXELS = 0.5;
const DISTANCE_TOLERANCE_TEXELS = 0.05;

const candidateCases = emitCandidateCases();
const existing = await readManifest();
const nativeCases = await nativeCasesFor(candidateCases, existing);
const evidence = buildEvidence(candidateCases, nativeCases);
const serialized = `${JSON.stringify(evidence, null, 2)}\n`;

if (checkOnly) {
  // Only what this kernel produces is compared. The similarity report is recomputed and printed,
  // and may differ from the stored one without failing: being more correct than msdfgen is not a
  // regression.
  const stored = existing.cases.map(({ id, candidateSha256, groundTruth }) => ({ id, candidateSha256, groundTruth }));
  const current = evidence.cases.map(({ id, candidateSha256, groundTruth }) => ({ id, candidateSha256, groundTruth }));
  if (JSON.stringify(stored) !== JSON.stringify(current)) {
    throw new Error('MTSDF oracle evidence is stale; run pnpm scripts run glyph:mtsdf-oracle:generate');
  }
} else {
  await writeFile(manifestPath, serialized);
}

process.stdout.write(
  `${evidence.cases
    .map(({ id, groundTruth, msdfgenSimilarity }) => {
      const truth = `median defects ${groundTruth.median.regions}, alpha defects ${groundTruth.alpha.regions}, distance error ${groundTruth.distanceErrorTexels.toFixed(3)} texels`;
      const similarity = msdfgenSimilarity
        ? `msdfgen similarity (report only): alpha ${msdfgenSimilarity.alpha.meanAbsoluteError.toFixed(3)}, median ${msdfgenSimilarity.median.meanAbsoluteError.toFixed(3)}, coverage ${msdfgenSimilarity.coverageMismatches}`
        : 'msdfgen not compared: the outline overlaps itself';
      return `${id}: ${truth}; ${similarity}`;
    })
    .join('\n')}\n`,
);

function emitCandidateCases() {
  const output = execFileSync(
    'cargo',
    [
      'run',
      '--manifest-path',
      cargoManifest,
      '--bin',
      'emit-oracle-corpus',
      '--features',
      'oracle',
      '--locked',
      '--quiet',
    ],
    { cwd: workspaceDirectory, encoding: 'utf8', maxBuffer: 2_000_000 },
  );
  return output
    .trim()
    .split('\n')
    .map((line) => {
      const [
        id,
        width,
        height,
        range,
        scaleX,
        scaleY,
        translateX,
        translateY,
        shapeDescription,
        hexadecimal,
        overlaps,
        medianRegions,
        medianArea,
        medianExtent,
        alphaRegions,
        alphaArea,
        alphaExtent,
        distanceError,
      ] = line.split('\t');
      const bytes = Buffer.from(hexadecimal, 'hex');
      if (bytes.length !== Number(width) * Number(height) * 4) {
        throw new Error(`${id} candidate byte length does not match its dimensions`);
      }
      return {
        id,
        width: Number(width),
        height: Number(height),
        range: Number(range),
        scale: [Number(scaleX), Number(scaleY)],
        translate: [Number(translateX), Number(translateY)],
        shapeDescription,
        bytes,
        overlaps: overlaps === '1',
        groundTruth: {
          median: {
            regions: Number(medianRegions),
            areaTexels: Number(medianArea),
            extentTexels: Number(medianExtent),
          },
          alpha: { regions: Number(alphaRegions), areaTexels: Number(alphaArea), extentTexels: Number(alphaExtent) },
          distanceErrorTexels: Number(distanceError),
        },
      };
    });
}

/** Stored msdfgen output for every case msdfgen is compared on; msdfgen runs only for the rest. */
async function nativeCasesFor(candidates, manifest) {
  const compared = candidates.filter((candidate) => !candidate.overlaps);
  const stored = new Map(
    manifest.cases
      .filter((entry) => entry.msdfgenSimilarity)
      .map((entry) => [entry.id, { request: requestOf(entry), bytes: entry.msdfgenSimilarity.nativeRgbaBase64 }]),
  );
  const missing = compared.filter((candidate) => {
    const entry = stored.get(candidate.id);
    return rerunNative || !entry || JSON.stringify(entry.request) !== JSON.stringify(requestOf(candidate));
  });
  if (missing.length > 0 && checkOnly) {
    throw new Error(`MTSDF oracle evidence has no msdfgen output for ${missing.map(({ id }) => id).join(', ')}`);
  }
  const generated = new Map((await generateNativeCases(missing)).map(({ id, bytes }) => [id, bytes]));
  return compared.map(({ id }) => ({
    id,
    bytes: generated.get(id) ?? Buffer.from(stored.get(id).bytes, 'base64'),
  }));
}

function requestOf({ width, height, range, scale, translate, shapeDescription }) {
  return { width, height, range, scale, translate, shapeDescription };
}

async function generateNativeCases(cases) {
  if (cases.length === 0) return [];
  const executable = execFileSync(process.execPath, [provisioner], {
    cwd: workspaceDirectory,
    encoding: 'utf8',
  }).trim();
  const temporaryDirectory = await mkdtemp('/tmp/pmndrs-mtsdf-oracle-');
  try {
    return await Promise.all(
      cases.map(async (testCase) => {
        const output = resolve(temporaryDirectory, `${testCase.id}.rgba`);
        execFileSync(
          executable,
          [
            'mtsdf',
            '-defineshape',
            testCase.shapeDescription,
            '-dimensions',
            String(testCase.width),
            String(testCase.height),
            '-ascale',
            String(testCase.scale[0]),
            String(testCase.scale[1]),
            '-translate',
            String(testCase.translate[0]),
            String(testCase.translate[1]),
            '-range',
            String(testCase.range),
            '-format',
            'bin',
            '-o',
            output,
            '-yflip',
          ],
          { cwd: workspaceDirectory },
        );
        return { id: testCase.id, bytes: await readFile(output) };
      }),
    );
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function buildEvidence(candidates, natives) {
  const nativeById = new Map(natives.map((entry) => [entry.id, entry.bytes]));
  const cases = candidates.map((candidate) => {
    const { groundTruth } = candidate;
    if (
      groundTruth.median.regions > 0 ||
      groundTruth.alpha.regions > 0 ||
      groundTruth.distanceErrorTexels > DISTANCE_TOLERANCE_TEXELS
    ) {
      throw new Error(`${candidate.id} does not reconstruct the fill of its outline: ${JSON.stringify(groundTruth)}`);
    }
    const native = nativeById.get(candidate.id);
    if (native && native.length !== candidate.bytes.length) {
      throw new Error(`${candidate.id} native byte length does not match the candidate`);
    }
    return {
      id: candidate.id,
      ...requestOf(candidate),
      overlaps: candidate.overlaps,
      candidateSha256: sha256(candidate.bytes),
      groundTruth,
      ...(native
        ? {
            msdfgenSimilarity: {
              ...compare(candidate.bytes, native),
              nativeSha256: sha256(native),
              nativeRgbaBase64: native.toString('base64'),
            },
          }
        : {}),
    };
  });

  return {
    schemaVersion: 1,
    kind: 'mtsdf-oracle',
    authority: {
      method: 'non-zero winding fill of the outline, flattened independently of the kernel',
      reconstruction: 'bilinear sample of each channel, then median of RGB or alpha, against 0.5',
      signToleranceTexels: SIGN_TOLERANCE_TEXELS,
      distanceToleranceTexels: DISTANCE_TOLERANCE_TEXELS,
      distance:
        'alpha at texel centres against exact distance to the boundary of the fill, beyond one quantization level',
    },
    framing: {
      pixelCenterSampling: true,
      distanceRangeFontUnits: 1_000,
      innerSize: [32, 32],
      padding: [4, 4],
    },
    msdfgenSimilarity: {
      role: 'similarity report on outlines without overlaps or self-crossings; never a gate',
      name: 'Chlumsky msdfgen',
      version: '1.13.0',
      tag: 'v1.13',
      commit: '1874bcf7d9624ccc85b4bc9a85d78116f690f35b',
      archiveSha256: '93cd1ad8918c1a78c5c96e82d4f4c77f0eb86c2e7e8579a0967e54196c4b7167',
      build: 'core-only',
      yOrientation: 'top-down-via-msdfgen-yflip',
    },
    cases,
  };
}

function compare(candidate, native) {
  let alphaAbsoluteError = 0;
  let alphaMaximumError = 0;
  let medianAbsoluteError = 0;
  let medianMaximumError = 0;
  let coverageMismatches = 0;
  let thresholdBoundaryDifferences = 0;
  const pixels = candidate.length / 4;
  for (let offset = 0; offset < candidate.length; offset += 4) {
    const alphaError = Math.abs(candidate[offset + 3] - native[offset + 3]);
    const candidateMedian = median(candidate[offset], candidate[offset + 1], candidate[offset + 2]);
    const nativeMedian = median(native[offset], native[offset + 1], native[offset + 2]);
    const medianError = Math.abs(candidateMedian - nativeMedian);
    alphaAbsoluteError += alphaError;
    alphaMaximumError = Math.max(alphaMaximumError, alphaError);
    medianAbsoluteError += medianError;
    medianMaximumError = Math.max(medianMaximumError, medianError);
    if (candidateMedian >= 128 !== nativeMedian >= 128) {
      thresholdBoundaryDifferences += 1;
      const separatedByQuantizationBand =
        (candidateMedian <= 126 && nativeMedian >= 129) || (nativeMedian <= 126 && candidateMedian >= 129);
      if (separatedByQuantizationBand) coverageMismatches += 1;
    }
  }
  return {
    alpha: {
      meanAbsoluteError: alphaAbsoluteError / pixels,
      maximumError: alphaMaximumError,
    },
    median: {
      meanAbsoluteError: medianAbsoluteError / pixels,
      maximumError: medianMaximumError,
    },
    coverageMismatches,
    thresholdBoundaryDifferences,
  };
}

function median(a, b, c) {
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readManifest() {
  try {
    return JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    if (!checkOnly && error && typeof error === 'object' && error.code === 'ENOENT') {
      return { cases: [] };
    }
    throw error;
  }
}
