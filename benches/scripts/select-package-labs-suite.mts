/**
 * Plans the Package performance jobs from the GitHub event: writes `shards`, `baseline` and `blocks` to `$GITHUB_OUTPUT` and the
 * selection report to `$GITHUB_STEP_SUMMARY` and `--report <file>`. An unlabelled pull request also needs the packed
 * candidate in `--candidate <directory>` (default `benches/.cache/labs-candidate`) to compare with the baseline.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { affectedBenchmarks, benchmarkSources } from './support/package-labs-affected.mts';
import {
  isReleaseEvent,
  packageLabsBaseline,
  packageLabsBlocks,
  planPackageLabs,
  previousStableRelease,
  selectPackageLabsSuite,
} from './support/package-labs-suite.mts';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const eventName = requireEnvironment('GITHUB_EVENT_NAME');
const eventPath = requireEnvironment('GITHUB_EVENT_PATH');
const outputPath = requireEnvironment('GITHUB_OUTPUT');
const payload: unknown = JSON.parse(await readFile(eventPath, 'utf8'));
const labels = pullRequestLabels(payload);
const requestedSuite = workflowSuite(payload);
const event = {
  eventName,
  ...(process.env.GITHUB_REF === undefined ? {} : { ref: process.env.GITHUB_REF }),
  ...(labels === undefined ? {} : { labels }),
  ...(requestedSuite === undefined ? {} : { requestedSuite }),
};
const suite = selectPackageLabsSuite(event);
const release = isReleaseEvent(event);
const sources = benchmarkSources(repositoryRoot);
const benchFiles = [...sources.benches.keys()];

const requestedVersion = release ? await releaseBaselineVersion() : workflowBaselineVersion(payload);
const baseline = pinBaseline(
  packageLabsBaseline({
    eventName: release ? 'workflow_dispatch' : eventName,
    ...(requestedVersion === undefined ? {} : { requestedVersion }),
  }),
);
const plan = planPackageLabs({
  suite,
  benchFiles,
  release,
  ...(suite === undefined ? await affectedByThisChange() : {}),
});
const report = `## Package performance selection\n\nCompared with \`${baseline}\`. ${plan.report}`;
const reportPath = argument('--report');
if (reportPath !== undefined) await writeFile(resolve(reportPath), report);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
await appendFile(
  outputPath,
  `shards=${JSON.stringify(plan.shards)}\nbaseline=${baseline}\nblocks=${packageLabsBlocks(release)}\n`,
);
process.stdout.write(report);

/** Every job of one run must compare with the same release, and `canary` moves with each push to main. */
function pinBaseline(spec: string): string {
  try {
    const version: unknown = JSON.parse(capture('pnpm', ['view', spec, 'version', '--json']));
    return typeof version === 'string' ? `@pmndrs/glyph@${version}` : spec;
  } catch (error) {
    process.stdout.write(`::warning::${spec} was not resolved: ${String(error)}\n`);
    return spec;
  }
}

/** Compares the two packages Labs would measure. Anything that prevents the comparison selects every bench. */
async function affectedByThisChange() {
  const temporaryRoot = await mkdtemp(resolve(tmpdir(), 'glyph-labs-plan-'));
  try {
    const candidateDirectory = resolve(repositoryRoot, argument('--candidate') ?? 'benches/.cache/labs-candidate');
    const candidate = await extract(candidateDirectory, resolve(temporaryRoot, 'candidate'));
    const downloads = resolve(temporaryRoot, 'download');
    await mkdir(downloads);
    capture('npm', ['pack', baseline, '--ignore-scripts', '--silent'], downloads);
    // `HEAD^1..HEAD` of a pull request's merge commit is exactly what the pull request changes on its base.
    const changedPaths = capture('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'])
      .split('\0')
      .filter((path) => path !== '');
    const { selected, runner } = affectedBenchmarks({
      sources,
      candidate,
      baseline: await extract(downloads, resolve(temporaryRoot, 'baseline')),
      changedPaths,
    });
    return { affected: selected, runner };
  } catch (error) {
    process.stdout.write(`::warning::Packages were not compared: ${String(error)}\n`);
    return {
      affected: new Map(benchFiles.map((file) => [file, ['(not compared)']])),
      failedOpen: 'the packages could not be compared.',
    };
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

/** Extracts the one archive in `directory`, returning the package root inside `destination`. */
async function extract(directory: string, destination: string): Promise<string> {
  const archives = (await readdir(directory)).filter((entry) => entry.endsWith('.tgz'));
  if (archives.length !== 1) throw new Error(`Expected one package archive in ${directory}`);
  await mkdir(destination, { recursive: true });
  capture('tar', ['-xzf', resolve(directory, archives[0]!), '-C', destination]);
  return resolve(destination, 'package');
}

function capture(command: string, arguments_: readonly string[], cwd = repositoryRoot): string {
  return execFileSync(command, arguments_, { cwd, encoding: 'utf8' });
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function releaseBaselineVersion(): Promise<string> {
  const manifest = JSON.parse(await readFile(resolve(repositoryRoot, 'packages/glyph/package.json'), 'utf8')) as {
    version: string;
  };
  const published = JSON.parse(capture('pnpm', ['view', '@pmndrs/glyph', 'versions', '--json'])) as string | string[];
  return previousStableRelease([published].flat(), manifest.version);
}

function pullRequestLabels(eventPayload: unknown): readonly string[] | undefined {
  if (!isNonArrayObject(eventPayload) || !isNonArrayObject(eventPayload.pull_request)) return undefined;
  const eventLabels = eventPayload.pull_request.labels;
  if (!Array.isArray(eventLabels)) return undefined;
  return eventLabels.flatMap((label) =>
    isNonArrayObject(label) && typeof label.name === 'string' ? [label.name] : [],
  );
}

function workflowSuite(eventPayload: unknown): string | undefined {
  if (!isNonArrayObject(eventPayload) || !isNonArrayObject(eventPayload.inputs)) return undefined;
  return typeof eventPayload.inputs.suite === 'string' ? eventPayload.inputs.suite : undefined;
}

function workflowBaselineVersion(eventPayload: unknown): string | undefined {
  if (!isNonArrayObject(eventPayload) || !isNonArrayObject(eventPayload.inputs)) return undefined;
  return typeof eventPayload.inputs.baseline_version === 'string' ? eventPayload.inputs.baseline_version : undefined;
}

function isNonArrayObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error(`${name} is required`);
  return value;
}
