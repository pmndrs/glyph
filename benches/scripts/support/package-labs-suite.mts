export const PACKAGE_LABS_SUITES = [
  'smoke',
  'layout',
  'measure',
  'glyphs',
  'publication',
  'spans',
  'batch',
  'style',
  'reflow',
  'stress',
  'cold',
  'edit',
  'assignment',
  'edit-sized',
  'multi-owner',
  'bulk-1024-profile',
  'frontier',
  'prepare-spans',
  'adapters',
  'full',
] as const;

export type PackageLabsSuite = (typeof PACKAGE_LABS_SUITES)[number];

/**
 * Suites that `full` leaves out. The `adapters` suite installs framework peers and a second Fiber v9 consumer, so it
 * runs only when selected, keeping the main-branch `full` run and its identity count unchanged.
 */
export const STANDALONE_PACKAGE_LABS_SUITES = ['adapters'] as const satisfies readonly PackageLabsSuite[];

/**
 * The bench files `full` runs, as Labs labels relative to its bench directory: every file except those carrying a
 * standalone suite's tag. Labs selects a file by the tag text it contains, so the same text excludes it here.
 */
export function fullSuiteBenchFiles(files: readonly { readonly label: string; readonly source: string }[]): string[] {
  return files
    .filter(({ source }) => !STANDALONE_PACKAGE_LABS_SUITES.some((suite) => source.includes(`@${suite}`)))
    .map(({ label }) => label);
}

interface PackageLabsEvent {
  readonly eventName: string;
  readonly labels?: readonly string[];
  readonly ref?: string;
  readonly requestedSuite?: string;
}

const packageLabsSuiteSet = new Set<string>(PACKAGE_LABS_SUITES);
const releaseRefPrefix = 'refs/tags/v';

export function isReleaseEvent(event: Pick<PackageLabsEvent, 'eventName' | 'ref'>): boolean {
  return event.eventName === 'push' && event.ref?.startsWith(releaseRefPrefix) === true;
}

/**
 * The suite an event asks for by name, or `undefined` for a pull request without a `benchmark:<suite>` label, whose
 * changed paths choose the work. A release tag asks for `full`. A push to main is not measured: it has no baseline.
 */
export function selectPackageLabsSuite(event: PackageLabsEvent): PackageLabsSuite | undefined {
  if (event.eventName === 'workflow_dispatch') return requirePackageLabsSuite(event.requestedSuite);
  if (event.eventName === 'push') {
    if (!isReleaseEvent(event)) throw new Error(`Package Labs does not run for push ref ${String(event.ref)}`);
    return 'full';
  }
  if (event.eventName !== 'pull_request') throw new Error(`Unsupported Package Labs event: ${event.eventName}`);

  const selected = (event.labels ?? [])
    .filter((label) => label.startsWith('benchmark:'))
    .map((label) => requirePackageLabsSuite(label.slice('benchmark:'.length)));
  const unique = [...new Set(selected)];
  if (unique.length === 0) return undefined;
  if (unique.includes('full')) return 'full';
  if (unique.length > 1) {
    throw new Error(
      `Select one focused benchmark label, not ${unique.map((suite) => `benchmark:${suite}`).join(', ')}`,
    );
  }
  return unique[0]!;
}

/** Manual runs may pin a stable published version; everything else compares with the moving canary tag. */
export function packageLabsBaseline(event: { readonly eventName: string; readonly requestedVersion?: string }): string {
  if (
    event.eventName === 'workflow_dispatch' &&
    event.requestedVersion !== undefined &&
    event.requestedVersion !== ''
  ) {
    if (!stableVersion.test(event.requestedVersion)) {
      throw new Error('Package Labs baseline_version must be an exact stable version such as 0.1.0');
    }
    return `@pmndrs/glyph@${event.requestedVersion}`;
  }
  return '@pmndrs/glyph@canary';
}

const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

/** The newest stable release older than `version`, so a release is never compared with itself or a canary. */
export function previousStableRelease(published: readonly string[], version: string): string {
  const order = (left: string, right: string) => {
    const [a, b] = [left, right].map((value) => value.split('.').map(Number));
    return a![0]! - b![0]! || a![1]! - b![1]! || a![2]! - b![2]!;
  };
  if (!stableVersion.test(version)) throw new Error(`Release version must be stable: ${version}`);
  const previous = published
    .filter((value) => stableVersion.test(value) && order(value, version) < 0)
    .sort(order)
    .at(-1);
  if (previous === undefined) throw new Error(`No published release precedes ${version}`);
  return previous;
}

/** Blocks per side of every CI comparison, pull request and release alike. */
export const PACKAGE_LABS_BLOCKS = 4;

const affectedTopics = ['label-edits', 'label-lifecycle', 'long-text', 'text-operations'] as const;
type AffectedTopic = (typeof affectedTopics)[number];

interface BenchSchedule {
  readonly minutes: number;
  readonly topic?: AffectedTopic;
}

/**
 * Minutes to measure one artifact over each bench file at `PACKAGE_LABS_BLOCKS`, and its topic on broad pull requests.
 * A comparison costs twice the listed minutes. The estimates balance release shards, apply the pull-request budget
 * and size the job limit in `package-performance.yml`.
 *
 * The slower side of each file in run 51677768347 on ubuntu-24.04 with Labs 0.16.0, fonts baked once per artifact.
 * `adapters.bench.ts` was never measured on CI, and its 5 is a guess: a local comparison of both versions took 8 minutes
 * on a Mac, installation included.
 */
const benchSchedules: Readonly<Partial<Record<string, BenchSchedule>>> = {
  'package/adapter-publication.bench.ts': { minutes: 0.4, topic: 'label-lifecycle' },
  'package/adapters.bench.ts': { minutes: 5 },
  'package/batching.bench.ts': { minutes: 1.4, topic: 'text-operations' },
  'package/cold.bench.ts': { minutes: 0.3, topic: 'label-lifecycle' },
  'package/common.bench.ts': { minutes: 0.5, topic: 'label-edits' },
  'package/edit-sized.bench.ts': { minutes: 6.2, topic: 'label-edits' },
  'package/edit.bench.ts': { minutes: 1.8, topic: 'long-text' },
  'package/framework-publication.bench.ts': { minutes: 0.2, topic: 'label-lifecycle' },
  'package/inspection.bench.ts': { minutes: 0.5, topic: 'text-operations' },
  'package/layout.bench.ts': { minutes: 0.8, topic: 'text-operations' },
  'package/lifecycle.bench.ts': { minutes: 5.3, topic: 'label-lifecycle' },
  'package/multi-owner.bench.ts': { minutes: 0.8, topic: 'long-text' },
  'package/outlines.bench.ts': { minutes: 0.2, topic: 'text-operations' },
  'package/prepared-operations.bench.ts': { minutes: 2.8, topic: 'text-operations' },
  'package/request-arena.bench.ts': { minutes: 0.2, topic: 'text-operations' },
  'package/sparse-assignment.bench.ts': { minutes: 2.1, topic: 'long-text' },
  'package/stress.bench.ts': { minutes: 1.3, topic: 'long-text' },
  'package/typegpu-publication.bench.ts': { minutes: 0.1, topic: 'label-lifecycle' },
  'unsafe-line-breaks.bench.ts': { minutes: 0.4, topic: 'long-text' },
};
const unmeasuredBenchMinutes = 5;
const adaptersBenchFile = 'package/adapters.bench.ts';
/** A pull request measures its affected files when its longest part fits this, and otherwise `smoke`. */
export const PULL_REQUEST_BUDGET_MINUTES = 20;
/** A full run splits into this many jobs, balanced by estimated minutes. */
const fullShardCount = 4;

export interface PackageLabsShard {
  readonly name: string;
  readonly suite: PackageLabsSuite;
  /** Space-separated bench labels for a part of `full`; empty runs the whole suite. */
  readonly files: string;
}

export interface PackageLabsPlan {
  readonly shards: readonly PackageLabsShard[];
  /** The job summary: what runs, what does not, and why. */
  readonly report: string;
}

export interface PackageLabsPlanInput {
  readonly suite: PackageLabsSuite | undefined;
  /** Bench labels `full` runs, plus the standalone adapters file. */
  readonly benchFiles: readonly string[];
  /** Bench label to what selected it; required when `suite` is `undefined`. */
  readonly affected?: ReadonlyMap<string, readonly string[]>;
  /** Changed paths that alter how benches are measured. */
  readonly runner?: readonly string[];
  /** Why nothing could be ruled out, in which case `affected` holds every bench. */
  readonly failedOpen?: string;
  /** A release also measures the framework adapters, which `full` leaves out. */
  readonly release?: boolean;
}

const adaptersShard: PackageLabsShard = { name: 'adapters', suite: 'adapters', files: '' };

export function planPackageLabs(input: PackageLabsPlanInput): PackageLabsPlan {
  const { suite, benchFiles } = input;
  if (suite !== undefined) {
    if (suite !== 'full') {
      return { shards: [{ name: suite, suite, files: '' }], report: `Runs the requested \`${suite}\` suite.\n` };
    }
    const shards = fullShards(benchFiles.filter((file) => file !== adaptersBenchFile));
    return {
      shards: input.release ? [...shards, adaptersShard] : shards,
      report: [
        `Runs \`full\`${input.release ? ' and `adapters`' : ''} in parallel shards.`,
        '',
        ...shards.map((shard) => `- \`${shard.name}\`: ${shard.files.replaceAll(' ', ', ')}`),
        '',
      ].join('\n'),
    };
  }

  const affected = input.affected;
  if (affected === undefined) throw new Error('A pull request without a benchmark label needs its affected benchmarks');
  const selected = benchFiles.filter((file) => affected.has(file));
  const parts = affectedShards(selected);
  const longest = Math.max(0, ...parts.map(shardMinutes));
  const withinBudget = longest <= PULL_REQUEST_BUDGET_MINUTES;
  const smoke: PackageLabsShard = { name: 'smoke', suite: 'smoke', files: '' };
  const runner = input.runner ?? [];
  const shards = withinBudget ? [...parts] : [smoke];
  // A runner change moves no package, so one common suite is enough to show the runner still measures.
  if (selected.length === 0 && runner.length > 0) shards.push(smoke);
  const cost = `${parts.length > 1 ? `in ${parts.length} parts, longest ` : ''}about ${Math.round(longest)} min compared`;
  const headline = !withinBudget
    ? `${selected.length} bench files are affected (${cost}), over the ${PULL_REQUEST_BUDGET_MINUTES} min pull-request budget: runs \`smoke\` only. The release run measures the rest; label \`benchmark:full\` to measure them here.`
    : selected.length > 0
      ? `Runs the ${selected.length} affected bench files (${cost}).`
      : runner.length > 0
        ? `No benchmark loads anything that differs; the runner changed (${listPaths(runner)}), so \`smoke\` runs.`
        : 'No benchmark loads anything that differs, so nothing is measured.';
  const status = (file: string) => (!affected.has(file) ? 'skipped' : withinBudget ? 'run' : 'deferred');
  return {
    shards,
    report: [
      headline,
      '',
      ...(input.failedOpen === undefined ? [] : [`Everything counts as affected: ${input.failedOpen}`, '']),
      '| bench file | status | because |',
      '| --- | --- | --- |',
      ...benchFiles.map(
        (file) =>
          `| ${file} | ${status(file)} | ${affected.has(file) ? listPaths(affected.get(file)!) : 'loads nothing that differs'} |`,
      ),
      '',
    ].join('\n'),
  };
}

/**
 * The jobs that measure a pull request's selected files: one when they fit the budget together, else one per topic. The
 * adapters job runs beside them, so its minutes add nothing to theirs.
 */
function affectedShards(selected: readonly string[]): PackageLabsShard[] {
  const files = selected.filter((file) => file !== adaptersBenchFile);
  const shards: PackageLabsShard[] =
    files.length > 0 && comparisonMinutes(files) <= PULL_REQUEST_BUDGET_MINUTES
      ? [{ name: 'affected', suite: 'full', files: files.join(' ') }]
      : affectedTopicShards(files);
  return files.length === selected.length ? shards : [...shards, adaptersShard];
}

function affectedTopicShards(files: readonly string[]): PackageLabsShard[] {
  return [...affectedTopics, 'unclassified'].flatMap((topic): PackageLabsShard[] => {
    const topicFiles = files.filter((file) => (benchSchedules[file]?.topic ?? 'unclassified') === topic);
    return topicFiles.length === 0 ? [] : [{ name: topic, suite: 'full', files: topicFiles.join(' ') }];
  });
}

/** Estimated minutes a shard spends comparing baseline with candidate. */
export function shardMinutes(shard: PackageLabsShard): number {
  return comparisonMinutes(shard.suite === 'adapters' ? [adaptersBenchFile] : shard.files.split(' '));
}

function comparisonMinutes(files: readonly string[]): number {
  return 2 * files.reduce((total, file) => total + minutesOf(file), 0);
}

function minutesOf(file: string): number {
  return benchSchedules[file]?.minutes ?? unmeasuredBenchMinutes;
}

const fullShardPrefix = 'full-';

/** Whether a planned shard is a part of the whole of `full`, rather than of an affected subset of it. */
export function isFullShard({ name }: { readonly name: string }): boolean {
  return name.startsWith(fullShardPrefix);
}

/** Longest file first into the emptiest shard. */
function fullShards(files: readonly string[]): PackageLabsShard[] {
  const shards = Array.from({ length: fullShardCount }, () => ({ minutes: 0, files: [] as string[] }));
  for (const file of [...files].sort((a, b) => minutesOf(b) - minutesOf(a))) {
    const shard = shards.reduce((best, next) => (next.minutes < best.minutes ? next : best));
    shard.files.push(file);
    shard.minutes += minutesOf(file);
  }
  return shards
    .filter((shard) => shard.files.length > 0)
    .map((shard, index) => ({ name: `${fullShardPrefix}${index + 1}`, suite: 'full', files: shard.files.join(' ') }));
}

function listPaths(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).map((path) => `\`${path}\``);
  return `${shown.join(', ')}${paths.length > shown.length ? ` and ${paths.length - shown.length} more` : ''}`;
}

export function requirePackageLabsSuite(value: string | undefined): PackageLabsSuite {
  if (value !== undefined && isPackageLabsSuite(value)) return value;
  throw new Error(`Unknown Package Labs suite: ${String(value)}`);
}

export function isPackageLabsSuite(value: string): value is PackageLabsSuite {
  return packageLabsSuiteSet.has(value);
}
