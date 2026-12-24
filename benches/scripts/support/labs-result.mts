import { readFile } from 'node:fs/promises';

/** Which side of a comparison produced a Labs result: the published base, or the package under review. */
export type LabsResultRole = 'baseline' | 'candidate';
export type LabsBaselineAvailability = 'complete' | 'published-no-outlines';

const publishedUnavailableOutlines = [
  [
    'outlines.bench.ts',
    'glyph outlines',
    'copy per-glyph metrics with outlines after text change',
    'copy per-glyph metrics with outlines after text change',
    {},
  ],
  [
    'outlines.bench.ts',
    'glyph outlines',
    'read every outline from an unchanged copy',
    'read every outline from an unchanged copy',
    {},
  ],
].map((identity) => JSON.stringify(identity));

/** The cases `full` holds, whether one run measures them or parallel shards do. */
export const fullLabsCaseCount = 220;

/** A full comparison must preserve every candidate identity, except the two declared unavailable published outlines. */
export function assertFullLabsCoverage(
  candidate: unknown,
  baseline: unknown,
  availability: LabsBaselineAvailability,
): void {
  const candidateIdentities = labsIdentitySet(candidate);
  if (candidateIdentities.size !== fullLabsCaseCount) {
    throw new Error(
      `Full Labs candidate must contain ${String(fullLabsCaseCount)} distinct identities; found ${String(candidateIdentities.size)}`,
    );
  }
  if (baseline === undefined) return;
  const expected = new Set(candidateIdentities);
  if (availability === 'published-no-outlines') {
    for (const identity of publishedUnavailableOutlines) {
      if (!expected.delete(identity)) throw new Error('Full Labs candidate is missing a documented outline identity');
    }
  }
  const actual = labsIdentitySet(baseline);
  const missing = [...expected].filter((identity) => !actual.has(identity));
  const extra = [...actual].filter((identity) => !expected.has(identity));
  if (missing.length !== 0 || extra.length !== 0) {
    throw new Error(
      `Full Labs baseline identity coverage mismatch (${availability}): ${String(missing.length)} missing, ${String(extra.length)} extra`,
    );
  }
}

function labsIdentitySet(result: unknown): Set<string> {
  if (!isRecord(result) || !Array.isArray(result.files)) throw new TypeError('Labs result is missing its files array');
  const identities = new Set<string>();
  for (const file of result.files) {
    if (!isRecord(file) || typeof file.file !== 'string' || !Array.isArray(file.benchmarks)) {
      throw new TypeError('Labs result has an invalid file identity');
    }
    for (const benchmark of file.benchmarks) {
      if (
        !isRecord(benchmark) ||
        typeof benchmark.groupName !== 'string' ||
        typeof benchmark.alias !== 'string' ||
        !Array.isArray(benchmark.runs)
      ) {
        throw new TypeError('Labs result has an invalid benchmark identity');
      }
      for (const run of benchmark.runs) {
        if (!isRecord(run) || typeof run.name !== 'string' || !isRecord(run.args) || Array.isArray(run.args)) {
          throw new TypeError('Labs result has an invalid run identity');
        }
        const identity = JSON.stringify([file.file, benchmark.groupName, benchmark.alias, run.name, run.args]);
        if (identities.has(identity)) throw new Error(`Full Labs result has a duplicate identity: ${identity}`);
        identities.add(identity);
      }
    }
  }
  return identities;
}

interface LabsRun {
  readonly error?: unknown;
  readonly name?: unknown;
}

interface LabsBenchmark {
  readonly alias?: unknown;
  readonly runs?: unknown;
}

interface LabsFile {
  readonly benchmarks?: unknown;
  readonly file?: unknown;
}

interface LabeledRun {
  readonly label: string;
  readonly run: LabsRun;
}

export async function readLabsResult(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function assertLabsResultSucceeded(path: string): Promise<void> {
  assertLabsResultHasNoErrors(await readLabsResult(path));
}

export function assertLabsResultHasNoErrors(result: unknown): void {
  acceptLabsResult(result, 'candidate');
}

/**
 * The candidate must pass every benchmark check. A baseline may fail checks that guard behavior it predates; Labs
 * reports those workloads as failed instead of comparing them.
 */
export function acceptLabsResult(result: unknown, role: LabsResultRole): void {
  const runs = labeledRuns(result);
  if (runs.length === 0) throw new Error('Labs result did not contain any benchmark runs');
  if (role === 'baseline') return;
  const failures = [
    ...runs.flatMap(({ label, run }) => (run.error === undefined ? [] : [`${label}: ${displayError(run.error)}`])),
    ...labsCrashes(result),
  ];
  if (failures.length !== 0) {
    throw new Error(`Labs recorded ${String(failures.length)} benchmark error(s):\n${failures.join('\n')}`);
  }
}

/** Labs lists a file whose worker died here, while the blocks that finished stay among the ordinary results. */
function labsCrashes(result: unknown): readonly string[] {
  if (!isRecord(result) || !Array.isArray(result.crashes)) return [];
  return result.crashes.map((crash: { file: string; error: string }) => `${crash.file}: ${crash.error}`);
}

/** The number of benchmark runs a result holds. */
export function labsRunCount(result: unknown): number {
  return labeledRuns(result).length;
}

/** The installed Labs release; results from another release use other sampling rules and do not compare. */
export async function installedLabsVersion(): Promise<string> {
  const path = new URL('../../node_modules/@pmndrs/labs/package.json', import.meta.url);
  return (JSON.parse(await readFile(path, 'utf8')) as { version: string }).version;
}

function labeledRuns(result: unknown): readonly LabeledRun[] {
  if (!isRecord(result) || !Array.isArray(result.files)) {
    throw new TypeError('Labs result is missing its files array');
  }
  const runs: LabeledRun[] = [];
  for (const file of result.files) {
    if (!isRecord(file) || !Array.isArray((file as LabsFile).benchmarks)) continue;
    for (const benchmark of (file as LabsFile).benchmarks as unknown[]) {
      if (!isRecord(benchmark) || !Array.isArray((benchmark as LabsBenchmark).runs)) continue;
      for (const run of (benchmark as LabsBenchmark).runs as unknown[]) {
        if (!isRecord(run)) continue;
        const label = `${displayName((file as LabsFile).file, '<unknown file>')} / ${displayName(
          (benchmark as LabsBenchmark).alias,
          '<unknown benchmark>',
        )} / ${displayName((run as LabsRun).name, '<unknown run>')}`;
        runs.push({ label, run: run as LabsRun });
      }
    }
  }
  return runs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function displayName(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length !== 0 ? value : fallback;
}

function displayError(value: unknown): string {
  if (isRecord(value) && typeof value.message === 'string') return value.message;
  return typeof value === 'string' ? value : JSON.stringify(value);
}
