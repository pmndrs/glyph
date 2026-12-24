/* @workflow { "name": "benchmark:release-comparison-check", "summary": "Verify exact-release Labs selection, comparable latency distributions and unsafe-input rejection.", "requirements": "Workspace Node toolchain.", "writes": "stdout" } */
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { packageLabsBaseline } from './support/package-labs-suite.mts';
import { packageLabsHarnessDigest, validateSavedPackageLabs } from './support/saved-package-labs.mts';
import { acceptLabsResult, assertFullLabsCoverage } from './support/labs-result.mts';
import {
  type LabsComparison,
  labsVerdict,
  type LabsRow,
  renderLabsSummary,
  renderShardReports,
  workflowCommand,
} from './support/labs-summary.mts';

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

const gateRow = (name: string, verdict: LabsRow['verdict'], change: number): LabsRow => ({
  name,
  verdict,
  change,
  ci: [change, change],
  p: 0.001,
  minDetectableChange: 0.01,
  baselineP50Ns: 1000,
  candidateP50Ns: 1000 * (1 + change),
});
const gateComparison = (benches: LabsComparison['benches'], failures: string[] = []): LabsComparison => ({
  outcome: 'slower',
  failures,
  warnings: [],
  benches,
});

test('warns about slowdowns beyond the limit and exits zero', () => {
  const comparison = gateComparison([
    gateRow('slow', 'slower', 0.54),
    gateRow('slightly slow', 'slower', 0.08),
    gateRow('noisy', 'inconclusive', 0.4),
    gateRow('quick', 'faster', -0.3),
    { name: 'predates', verdict: 'failed', reason: 'baseline ✦ unsupported' },
  ]);

  assert.deepEqual(labsVerdict(comparison, 10), {
    commands:
      '::warning::slow is 54.0%25 slower (limit 10%25)\n' +
      '::notice::No answer for 2 of 5 benches: noisy (±1.0%25), predates (failed on the baseline)\n',
    exitCode: 0,
  });
  assert.doesNotMatch(labsVerdict(comparison).commands, /slower/u);
  const summary = renderLabsSummary({
    suite: 'full',
    baseline: 'a',
    candidate: 'b',
    comparison,
    warnSlowerPercent: 10,
  });
  assert.match(summary, /^> ⚠ slow is 54\.0% slower \(limit 10%\)$/mu);
});

test('fails a run that left something unmeasured, and says so', () => {
  const broken = gateComparison([
    gateRow('fine', 'neutral', 0),
    { name: 'broken', verdict: 'failed', reason: 'candidate ✦ threw' },
  ]);
  assert.deepEqual(labsVerdict(broken, 10), {
    commands: '::error::broken was not measured: candidate ✦ threw\n',
    exitCode: 1,
  });
  const empty = gateComparison([], ['lost']);
  assert.equal(labsVerdict(empty, 10).exitCode, 1);
  assert.match(labsVerdict(empty, 10).commands, /::error::Not measured: nothing was compared: lost\n/u);
  const summary = renderLabsSummary({ suite: 'full', baseline: 'a', candidate: 'b', comparison: empty });
  assert.match(summary, /\*\*Not measured:\*\* no bench could be compared/u);
  assert.doesNotMatch(summary, /neutral\.$/mu);
});

// The shape of the first report on Labs 0.16: nothing slower, and two benches it could not resolve.
const unresolved = (change: number, ...extra: LabsRow[]): LabsComparison => ({
  outcome: 'incomplete',
  failures: [],
  warnings: [],
  benches: [
    ...['a', 'b', 'c', 'd'].map((name) => gateRow(name, 'neutral', 0)),
    { ...gateRow('measure 100 unchanged labels', 'inconclusive', change), minDetectableChange: 0.059 },
    { ...gateRow('publish after text change', 'inconclusive', 0.01), minDetectableChange: 0.055 },
    ...extra,
  ],
});
const noAnswer =
  'No answer for 2 of 6 benches: measure 100 unchanged labels (±5.9%), publish after text change (±5.5%)';

test('names inconclusive benches in one notice, never as a slowdown or as neutral', () => {
  for (const change of [0.02, 0.25]) {
    assert.deepEqual(labsVerdict(unresolved(change), 10), {
      commands: workflowCommand('notice', noAnswer),
      exitCode: 0,
    });
    const summary = renderLabsSummary({
      suite: 'smoke',
      baseline: 'a',
      candidate: 'b',
      comparison: unresolved(change),
      warnSlowerPercent: 10,
    });
    assert.ok(summary.split('\n').includes(`> ⚠ ${noAnswer}`), summary);
    assert.doesNotMatch(summary, /limit 10%|compared benches are neutral/u);
  }
});

test('still names inconclusive benches beside a slow one, in the summary and the joined report', async (context) => {
  const comparison = unresolved(0.02, gateRow('slow', 'slower', 0.54));
  const answer = noAnswer.replace('of 6', 'of 7');
  assert.deepEqual(labsVerdict(comparison, 10), {
    commands: workflowCommand('warning', 'slow is 54.0% slower (limit 10%)') + workflowCommand('notice', answer),
    exitCode: 0,
  });
  const input = { suite: 'smoke', baseline: 'a', candidate: 'b', comparison, warnSlowerPercent: 10 };
  assert.ok(renderLabsSummary(input).includes(`> ⚠ ${answer}\n`));

  const directory = mkdtempSync(join(tmpdir(), 'glyph-labs-unanswered-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'smoke'));
  writeFileSync(join(directory, 'smoke', 'comparison.json'), JSON.stringify(comparison));
  const report = await renderShardReports({
    shards: [{ name: 'smoke', files: '' }],
    directory,
    warnSlowerPercent: 10,
  });
  assert.equal(report.markdown, `> ⚠ slow is 54.0% slower (limit 10%)\n> ⚠ shard smoke: ${answer}\n`);
  assert.equal(report.commands, '');
});

test('escapes what a workflow command cannot carry', () => {
  assert.equal(workflowCommand('warning', '100%\r\nnext %0A'), '::warning::100%25%0D%0Anext %250A\n');
});

test('names a planned shard that has no comparison ahead of the other reports', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'glyph-labs-shards-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'full-1'));
  mkdirSync(join(directory, 'full-3'));
  writeFileSync(
    join(directory, 'full-1', 'comparison.json'),
    JSON.stringify(gateComparison([gateRow('slow', 'slower', 0.54)])),
  );
  writeFileSync(join(directory, 'full-1', 'summary.md'), 'first shard report');
  writeFileSync(join(directory, 'full-3', 'summary.md'), 'stopped early');
  mkdirSync(join(directory, 'full-4'));
  writeFileSync(
    join(directory, 'full-4', 'comparison.json'),
    JSON.stringify(
      gateComparison([
        gateRow('fine', 'neutral', 0),
        { name: 'broken', verdict: 'failed', reason: 'candidate ✦ threw' },
      ]),
    ),
  );

  const report = await renderShardReports({
    shards: [
      { name: 'full-1', files: 'a.bench.ts' },
      { name: 'full-2', files: 'b.bench.ts c.bench.ts' },
      { name: 'full-3', files: '' },
      { name: 'full-4', files: 'd.bench.ts' },
    ],
    directory,
    warnSlowerPercent: 10,
  });

  assert.equal(
    report.markdown,
    [
      '> ⚠ **Not measured:** shard full-2 has no comparison: b.bench.ts, c.bench.ts',
      '> ⚠ **Not measured:** shard full-3 has no comparison',
      '> ⚠ **Not measured:** shard full-4: broken was not measured: candidate ✦ threw',
      '> ⚠ slow is 54.0% slower (limit 10%)',
      '',
      'first shard report',
      'stopped early',
    ].join('\n'),
  );
  assert.equal(report.exitCode, 1);
  assert.equal(
    report.commands,
    '::error::Not measured: shard full-2 has no comparison: b.bench.ts, c.bench.ts\n' +
      '::error::Not measured: shard full-3 has no comparison\n',
  );
});

/** Writes the shard comparisons of a plan and renders the report over them. */
async function reportOver(context: TestContext, shards: Readonly<Record<string, LabsComparison['benches']>>) {
  const directory = mkdtempSync(join(tmpdir(), 'glyph-labs-coverage-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, benches] of Object.entries(shards)) {
    mkdirSync(join(directory, name));
    writeFileSync(join(directory, name, 'comparison.json'), JSON.stringify(gateComparison(benches)));
  }
  return await renderShardReports({ shards: Object.keys(shards).map((name) => ({ name, files: '' })), directory });
}
const cases = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => gateRow(`case ${String(from + index)}`, 'neutral', 0));

test('accepts a full plan whose shards hold every case, with or without a baseline for each', async (context) => {
  const outline = { name: 'case 219', verdict: 'missing', reason: 'only in candidate' } as const;
  const report = await reportOver(context, { 'full-1': cases(0, 110), 'full-2': [...cases(110, 219), outline] });
  assert.deepEqual(report, { markdown: report.markdown, commands: '', exitCode: 0 });
  assert.doesNotMatch(report.markdown, /ran in no shard/u);
});

test('reports a case a full plan lost between its shards, and fails', async (context) => {
  const report = await reportOver(context, {
    'full-1': cases(0, 110),
    'full-2': [
      ...cases(110, 219),
      { name: 'case 219', verdict: 'missing', reason: 'only in baseline' },
      { name: 'worker', verdict: 'failed', reason: 'baseline ✦ exited' },
    ],
  });
  const note = '1 of 220 full-suite cases ran in no shard: case 219';
  assert.ok(report.markdown.startsWith(`> ⚠ **Not measured:** ${note}\n`), report.markdown);
  assert.equal(report.commands, workflowCommand('error', `Not measured: ${note}`));
  assert.equal(report.exitCode, 1);
});

test('does not count the cases of a partial plan', async (context) => {
  const report = await reportOver(context, { affected: cases(0, 5), adapters: cases(5, 8) });
  assert.equal(report.commands, '');
  assert.equal(report.exitCode, 0);
});

test('reports a run that stopped early as not measured', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'glyph-labs-stopped-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('run-package-labs.mts', import.meta.url));
  const run = spawnSync(
    process.execPath,
    [script, '--candidate', join(directory, 'absent.tgz'), '--output', directory],
    {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    },
  );

  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /^::error::Not measured: smoke suite: ENOENT/mu);
  assert.match(readFileSync(join(directory, 'summary.md'), 'utf8'), /\*\*Not measured\.\*\*/u);
});

test('refuses a Labs result it cannot identify every run of', () => {
  const run = { name: 'run', args: {} };
  const benchmark = { groupName: 'group', alias: 'alias', runs: [run] };
  const file = { file: 'a.bench.ts', benchmarks: [benchmark] };
  const coverage = (result: unknown) => () => assertFullLabsCoverage(result, undefined, 'complete');

  for (const result of [undefined, null, 'files', {}, { files: {} }]) {
    assert.throws(coverage(result), { name: 'TypeError', message: 'Labs result is missing its files array' });
  }
  for (const [invalid, message] of [
    [null, 'file'],
    [{ ...file, file: 1 }, 'file'],
    [{ ...file, benchmarks: {} }, 'file'],
    [{ ...file, benchmarks: [null] }, 'benchmark'],
    [{ ...file, benchmarks: [{ ...benchmark, groupName: 1 }] }, 'benchmark'],
    [{ ...file, benchmarks: [{ ...benchmark, alias: 1 }] }, 'benchmark'],
    [{ ...file, benchmarks: [{ ...benchmark, runs: {} }] }, 'benchmark'],
    [{ ...file, benchmarks: [{ ...benchmark, runs: [null] }] }, 'run'],
    [{ ...file, benchmarks: [{ ...benchmark, runs: [{ ...run, name: 1 }] }] }, 'run'],
    [{ ...file, benchmarks: [{ ...benchmark, runs: [{ ...run, args: null }] }] }, 'run'],
    [{ ...file, benchmarks: [{ ...benchmark, runs: [{ ...run, args: [] }] }] }, 'run'],
  ] as const) {
    assert.throws(coverage({ files: [invalid] }), {
      name: 'TypeError',
      message: new RegExp(`invalid ${message} identity`, 'u'),
    });
  }
  assert.throws(
    coverage({ files: [{ ...file, benchmarks: [{ ...benchmark, runs: [run, run] }] }] }),
    /duplicate identity: \["a\.bench\.ts","group","alias","run",\{\}\]/u,
  );
  // Two arguments of one workload are two identities.
  assert.throws(
    coverage({ files: [{ ...file, benchmarks: [{ ...benchmark, runs: [run, { ...run, args: { size: 2 } }] }] }] }),
    /found 2$/u,
  );
});

test('names every failed run it can read, whatever shape the rest of the result has', () => {
  const failing = (error: unknown) => ({ files: [{ file: 'a.bench.ts', benchmarks: [{ runs: [{ error }] }] }] });
  const candidate = (result: unknown) => () => acceptLabsResult(result, 'candidate');

  assert.throws(
    candidate({
      files: [null, { benchmarks: 1 }, { benchmarks: [null, { runs: 1 }, { runs: [null, { error: 'bare' }] }] }],
    }),
    /<unknown file> \/ <unknown benchmark> \/ <unknown run>: bare/u,
  );
  assert.throws(
    candidate(failing({ message: 'thrown' })),
    /a\.bench\.ts \/ <unknown benchmark> \/ <unknown run>: thrown/u,
  );
  assert.throws(candidate(failing({ code: 7 })), /<unknown run>: \{"code":7\}/u);
  assert.throws(candidate({ files: 1 }), { name: 'TypeError', message: 'Labs result is missing its files array' });
});
