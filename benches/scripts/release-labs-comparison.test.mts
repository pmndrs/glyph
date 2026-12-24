/* @workflow { "name": "benchmark:release-comparison-check", "summary": "Verify exact-release Labs selection, comparable latency distributions and unsafe-input rejection.", "requirements": "Workspace Node toolchain.", "writes": "stdout" } */
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { packageLabsBaseline } from './support/package-labs-suite.mts';
import { packageLabsHarnessDigest, validateSavedPackageLabs } from './support/saved-package-labs.mts';
import { acceptLabsResult, assertFullLabsCoverage } from './support/labs-result.mts';
import { labsGateFailures, type LabsComparison, type LabsRow, renderLabsSummary } from './support/labs-summary.mts';

test('pins manual and release comparisons while pull requests follow canary', () => {
  assert.equal(
    packageLabsBaseline({ eventName: 'workflow_dispatch', requestedVersion: '0.1.0' }),
    '@pmndrs/glyph@0.1.0',
  );
  assert.equal(packageLabsBaseline({ eventName: 'workflow_dispatch', requestedVersion: '' }), '@pmndrs/glyph@canary');
  assert.equal(packageLabsBaseline({ eventName: 'workflow_dispatch' }), '@pmndrs/glyph@canary');
  assert.equal(packageLabsBaseline({ eventName: 'pull_request', requestedVersion: '0.1.0' }), '@pmndrs/glyph@canary');
  for (const requestedVersion of ['latest', '^0.1.0', '0.1', '0.1.0 --suite full', '0.1.0; echo bad', '01.1.0']) {
    assert.throws(
      () => packageLabsBaseline({ eventName: 'workflow_dispatch', requestedVersion }),
      /exact stable version/u,
    );
  }
});

function savedFixture() {
  const expected = {
    version: '0.1.0',
    sha256: 'exact-package-digest',
    suite: 'full',
    blocks: 8,
    labsVersion: '0.16.0',
  };
  const manifest = {
    ...expected,
    harnessDigest: packageLabsHarnessDigest(),
    candidate: { version: expected.version, sha256: expected.sha256 },
  };
  const result = {
    git: { commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() },
    blocks: 8,
    hardware: { cpu: cpus()[0]!.model.trim(), arch: `${process.arch}-${process.platform}`, runtime: 'node' },
    context: { version: process.versions.node },
    files: [{ file: 'fixture.bench.ts', benchmarks: [{ runs: [{ name: 'fixture' }] }] }],
  };
  return { expected, manifest, result };
}

test('accepts saved timings only for the exact package and matching benchmark environment', () => {
  const { expected, manifest, result } = savedFixture();
  assert.doesNotThrow(() => validateSavedPackageLabs(manifest, result, expected));
  assert.doesNotThrow(() =>
    validateSavedPackageLabs({ ...manifest, baselineAvailability: 'published-no-outlines' }, result, expected),
  );
  assert.throws(
    () => validateSavedPackageLabs(manifest, result, { ...expected, sha256: 'another-package' }),
    /do not match/u,
  );
  assert.throws(() => validateSavedPackageLabs(manifest, result, { ...expected, suite: 'smoke' }), /do not match/u);
  assert.throws(() => validateSavedPackageLabs(manifest, result, { ...expected, blocks: 4 }), /do not match/u);
  assert.throws(
    () => validateSavedPackageLabs({ ...manifest, labsVersion: '0.9.0' }, result, expected),
    /timed by @pmndrs\/labs 0\.9\.0, but 0\.16\.0 is installed/u,
  );
  assert.throws(
    () => validateSavedPackageLabs({ ...manifest, profiling: { profileTag: '@target' } }, result, expected),
    /Diagnostic profiling results cannot be reused/u,
  );
  result.hardware.cpu = 'different CPU';
  assert.throws(() => validateSavedPackageLabs(manifest, result, expected), /cross-machine/u);
});

test('full suite enforces exact declared baseline identities, including published outline absence', () => {
  const ordinary: {
    file: string;
    groupName: string;
    alias: string;
    runs: { name: string; args: Record<string, unknown>; error?: string }[];
  }[] = Array.from({ length: 218 }, (_, index) => ({
    file: 'fixture.bench.ts',
    groupName: 'fixture',
    alias: `workload ${String(index)}`,
    runs: [{ name: `workload ${String(index)}`, args: {} }],
  }));
  const outlines = [
    'copy per-glyph metrics with outlines after text change',
    'read every outline from an unchanged copy',
  ].map((name) => ({
    file: 'outlines.bench.ts',
    groupName: 'glyph outlines',
    alias: name,
    runs: [{ name, args: {} }],
  }));
  const result = (items: typeof ordinary) => ({
    files: items.map(({ file, groupName, alias, runs }) => ({ file, benchmarks: [{ groupName, alias, runs }] })),
  });
  const candidate = result([...ordinary, ...outlines]);
  const full = result([...ordinary, ...outlines]);
  const published = result(ordinary);
  assert.doesNotThrow(() => assertFullLabsCoverage(candidate, full, 'complete'));
  assert.doesNotThrow(() => assertFullLabsCoverage(candidate, published, 'published-no-outlines'));
  const failedBaseline = result([
    { ...ordinary[0]!, runs: [{ ...ordinary[0]!.runs[0]!, error: 'older API failed check' }] },
    ...ordinary.slice(1),
    ...outlines,
  ]);
  assert.doesNotThrow(() => assertFullLabsCoverage(candidate, failedBaseline, 'complete'));
  assert.doesNotThrow(() => acceptLabsResult(failedBaseline, 'baseline'));
  assert.throws(() => assertFullLabsCoverage(candidate, published, 'complete'), /coverage mismatch/u);
  assert.throws(
    () => assertFullLabsCoverage(candidate, result(ordinary.slice(1)), 'published-no-outlines'),
    /coverage mismatch/u,
  );
  assert.throws(
    () => assertFullLabsCoverage(candidate, result([...ordinary.slice(1), ...outlines]), 'complete'),
    /coverage mismatch/u,
  );
  assert.throws(
    () => assertFullLabsCoverage(result([...ordinary.slice(1), ...outlines]), full, 'complete'),
    /220 distinct/u,
  );
  const wrongOutlines = result([...ordinary, outlines[0]!]);
  assert.throws(() => assertFullLabsCoverage(candidate, wrongOutlines, 'published-no-outlines'), /coverage mismatch/u);
  const unexpected = { ...ordinary[0]!, alias: 'unexpected', runs: [{ name: 'unexpected', args: {} }] };
  assert.throws(
    () => assertFullLabsCoverage(candidate, result([...ordinary.slice(1), ...outlines, unexpected]), 'complete'),
    /coverage mismatch/u,
  );
});

test('saved timing digests track actual edited, added, removed and fixture bytes', () => {
  const { expected, manifest, result } = savedFixture();
  const previousDirectory = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), 'glyph-labs-harness-'));
  try {
    execFileSync('git', ['init', '--quiet', directory]);
    process.chdir(directory);
    mkdirSync('benches/labs/package', { recursive: true });
    mkdirSync('benches/fixtures', { recursive: true });
    const benchmark = 'benches/labs/package/example.bench.ts';
    const fixture = 'benches/fixtures/font with spaces.glb';
    const lockfile = 'pnpm-lock.yaml';
    writeFileSync(benchmark, 'original benchmark');
    writeFileSync(fixture, Buffer.from([0, 1, 255]));
    writeFileSync(lockfile, 'original lockfile');
    execFileSync('git', ['add', '-f', benchmark, fixture, lockfile]);
    const harnessDigest = packageLabsHarnessDigest();
    process.chdir('benches');
    assert.equal(
      packageLabsHarnessDigest(),
      harnessDigest,
      'harness identity is independent of the workflow directory',
    );
    process.chdir(directory);
    const saved = { ...manifest, harnessDigest };
    assert.doesNotThrow(() => validateSavedPackageLabs(saved, result, expected));
    for (const [path, original, changed] of [
      [benchmark, 'original benchmark', 'edited benchmark'],
      [fixture, Buffer.from([0, 1, 255]), Buffer.from([0, 2, 255])],
      [lockfile, 'original lockfile', 'edited lockfile'],
    ] as const) {
      writeFileSync(path, changed);
      assert.throws(() => validateSavedPackageLabs(saved, result, expected), /digest changed/u);
      writeFileSync(path, original);
      assert.equal(packageLabsHarnessDigest(), harnessDigest);
    }
    const added = 'benches/labs/package/helper.ts';
    writeFileSync(added, 'new input');
    assert.notEqual(packageLabsHarnessDigest(), harnessDigest);
    rmSync(added);
    assert.equal(packageLabsHarnessDigest(), harnessDigest);
    rmSync(benchmark);
    assert.throws(() => validateSavedPackageLabs(saved, result, expected), /digest changed/u);
    assert.throws(
      () => validateSavedPackageLabs({ ...manifest, harnessDigest: null }, result, expected),
      /digest changed/u,
    );
  } finally {
    process.chdir(previousDirectory);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects saved candidate benchmark failures', () => {
  const { expected, manifest, result } = savedFixture();
  const failed = {
    ...result,
    files: [{ file: 'bad.bench.ts', benchmarks: [{ runs: [{ name: 'bad', error: 'failed' }] }] }],
  };
  assert.throws(() => validateSavedPackageLabs(manifest, failed, expected), /benchmark error/u);
});

test('reports absolute changes and workload medians without hiding large neutral workloads', () => {
  const row = (name: string, verdict: LabsRow['verdict'], baselineP50Ns: number, candidateP50Ns: number): LabsRow => ({
    name,
    verdict,
    baselineP50Ns,
    candidateP50Ns,
    change: candidateP50Ns / baselineP50Ns - 1,
    ci: [0.4, 1.1],
    p: 0.001,
    minDetectableChange: 0.01,
  });
  const summary = renderLabsSummary({
    suite: 'full',
    baseline: 'old',
    candidate: 'new',
    comparison: {
      outcome: 'slower',
      failures: [],
      warnings: [],
      benches: [
        row('tiny', 'slower', 800, 2e3),
        row('small', 'slower', 5e5, 1e6),
        row('medium', 'slower', 2e6, 3e6),
        row('large', 'neutral', 4e6, 6e9),
        { name: 'other mode', verdict: 'skipped', reason: 'sampling changed from batched to unbatched' },
      ],
    },
  });
  assert.match(summary, /0 faster · 3 slower · 1 neutral · 0 inconclusive · 1 skipped · outcome: slower/u);
  assert.match(summary, /Latency distribution across 4 comparable workload p50s/u);
  assert.match(summary, /\| Median workload p50 \| 1\.250ms \| 2\.000ms \|/u);
  assert.match(summary, /\| Workloads ≤1 ms \| 2 \| 2 \|/u);
  assert.match(summary, /\| Workloads ≤2 ms \| 3 \| 2 \|/u);
  assert.match(summary, /\| Workloads ≤3 ms \| 3 \| 3 \|/u);
  assert.match(summary, /\| Workloads >3 ms \| 1 \| 1 \|/u);
  assert.match(summary, /\| large \| 4\.00ms \| 6\.00s \| \+5996\.000ms \|/u);
  assert.match(summary, /\| tiny \| 800\.00ns \| 2\.00µs \| \+0\.001ms \|/u);
  assert.ok(summary.indexOf('| large |') < summary.indexOf('| medium |'));
});

test('fails a release gate on slowdowns beyond the limit, never on unresolved or baseline-only cases', () => {
  const row = (name: string, verdict: LabsRow['verdict'], change: number): LabsRow => ({
    name,
    verdict,
    change,
    ci: [change, change],
    p: 0.001,
    minDetectableChange: 0.01,
    baselineP50Ns: 1000,
    candidateP50Ns: 1000 * (1 + change),
  });
  const gate = (benches: LabsComparison['benches']) =>
    labsGateFailures({ outcome: 'failed', failures: [], warnings: [], benches }, 10);

  assert.deepEqual(
    gate([
      row('slow', 'slower', 0.54),
      row('slightly slow', 'slower', 0.08),
      row('noisy', 'inconclusive', 0.4),
      row('quick', 'faster', -0.3),
      { name: 'batched differently', verdict: 'skipped', reason: 'sampling changed from batched to unbatched' },
      { name: 'predates', verdict: 'failed', reason: 'baseline ✦ unsupported' },
      { name: 'broken', verdict: 'failed', reason: 'candidate ✦ threw' },
    ]),
    ['slow is 54.0% slower (limit 10%)', 'broken failed: candidate ✦ threw'],
  );
  assert.equal(gate([]).length, 1);
});
