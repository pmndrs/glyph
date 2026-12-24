/* @workflow {
  "name": "benchmark:labs-package",
  "summary": "Benchmark common installed-package workflows by default, select a focused/full pmndrs/labs suite, or capture a tagged diagnostic CPU profile.",
  "requirements": "Network access for registry specs, or one or two packed @pmndrs/glyph .tgz artifacts. Never builds workspace source. --saved-candidate <report-directory> reuses an exact artifact's saved candidate instead of timing it again, with matching environment and Labs version checks. Accepts --suite smoke|layout|measure|glyphs|publication|spans|batch|style|reflow|stress|cold|edit|assignment|edit-sized|multi-owner|bulk-1024-profile|frontier|prepare-spans|adapters|full; `full` excludes the standalone `adapters` suite, which installs React Three Fiber 10.0.0-alpha.6 with its test renderer, Vue, Tres and happy-dom into each consumer plus a second consumer of the same artifact with Fiber 9.7.0. Full baselines require all 220 candidate identities unless --baseline-availability published-no-outlines explicitly permits the two documented outline omissions. With --suite full, --files '<labels>' runs that part of it without the identity count. With --baseline, --warn-slower-percent <n> prints a warning for each significant slowdown beyond n% and still exits zero; the run exits non-zero only when something was not measured (nothing compared, or a candidate case failed). Optional candidate-only diagnostic profiling requires both --profile-tag <@tag> and --cpu-profile-output <directory>; it selects that Labs tag and cannot be combined with --baseline or --saved-candidate. Profiled timings are diagnostic and are not a normal performance comparison.",
  "writes": "Ignored Labs results, an artifact manifest, and a Markdown summary.md (also appended to $GITHUB_STEP_SUMMARY when set) under --output (default .cache/labs-package); optional V8 CPU profiles are written under --cpu-profile-output."
} */
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  acceptLabsResult,
  assertFullLabsCoverage,
  installedLabsVersion,
  labsRunCount,
  type LabsResultRole,
  type LabsBaselineAvailability,
  readLabsResult,
} from './support/labs-result.mts';
import {
  labsVerdict,
  type LabsComparison,
  renderLabsSummary,
  workflowCommand,
  writeLabsSummary,
} from './support/labs-summary.mts';
import {
  type AdapterFiberLine,
  consumerImportModule,
  consumerImportSource,
  installedAdapterDependencies,
  installedPackageDependencies,
} from './support/package-labs-dependencies.mts';
import { fullSuiteBenchFiles, type PackageLabsSuite, requirePackageLabsSuite } from './support/package-labs-suite.mts';
import { packageLabsHarnessDigest, validateSavedPackageLabs } from './support/saved-package-labs.mts';

interface Options {
  readonly baseline?: string;
  readonly blocks: number;
  readonly candidate: string;
  readonly output: string;
  readonly profileTag?: string;
  readonly cpuProfileOutput?: string;
  readonly suite: PackageLabsSuite;
  /** A part of `full`, as bench labels. */
  readonly files?: readonly string[];
  /** Warn about each bench slower than this percentage. */
  readonly warnSlowerPercent?: number;
  readonly savedCandidate?: string;
  readonly baselineAvailability: LabsBaselineAvailability;
}

interface InstalledArtifact {
  readonly installRoot: string;
  readonly packageRoot: string;
  readonly requested: string;
  readonly sha256?: string;
  readonly version: string;
  /** The same artifact installed beside React Three Fiber 9; only the `adapters` suite installs it. */
  readonly fiberV9?: { readonly installRoot: string; readonly packageRoot: string };
}

const execute = promisify(execFile);
const benchesRoot = fileURLToPath(new URL('..', import.meta.url));
const workspaceRoot = resolve(benchesRoot, '..');
const labsExecutable = resolve(benchesRoot, 'node_modules/.bin/labs');
const labsResults = resolve(benchesRoot, '.cache/labs-store/results');
const labsBenchDirectory = resolve(benchesRoot, 'labs');
const options = await parseOptions(process.argv.slice(2));
const output = resolve(benchesRoot, options.output);
const resolvedCpuProfileDirectory =
  options.cpuProfileOutput === undefined ? undefined : resolve(benchesRoot, options.cpuProfileOutput);
const temporaryRoot = await mkdtemp(resolve(tmpdir(), 'glyph-labs-package-'));

await mkdir(output, { recursive: true });
if (resolvedCpuProfileDirectory !== undefined) await mkdir(resolvedCpuProfileDirectory, { recursive: true });

try {
  const harnessDigest = packageLabsHarnessDigest();
  const labsVersion = await installedLabsVersion();
  const baseline =
    options.baseline === undefined ? undefined : await installArtifact('baseline', options.baseline, temporaryRoot);
  const candidate = await installArtifact('candidate', options.candidate, temporaryRoot);
  const baselineRunName = baseline === undefined ? undefined : artifactRunName('baseline', baseline);
  const candidateRunName = `${artifactRunName('candidate', candidate)}${
    options.profileTag === undefined ? '' : '-diagnostic-profile'
  }`;
  const savedCandidate =
    options.savedCandidate === undefined ? undefined : resolve(benchesRoot, options.savedCandidate);
  if (savedCandidate !== undefined) {
    const manifest = await readLabsResult(resolve(savedCandidate, 'manifest.json'));
    const result = await readLabsResult(resolve(savedCandidate, 'candidate.json'));
    validateSavedPackageLabs(manifest, result, {
      ...artifactIdentity(candidate),
      suite: options.suite,
      blocks: options.blocks,
      labsVersion,
    });
    await mkdir(labsResults, { recursive: true });
    await copyFile(resolve(savedCandidate, 'candidate.json'), resolve(labsResults, `${candidateRunName}.json`));
    await copyFile(resolve(savedCandidate, 'manifest.json'), resolve(output, 'saved-candidate-manifest.json'));
    process.stdout.write(
      `Reusing saved candidate timings from ${savedCandidate}; candidate will not be benchmarked again\n`,
    );
  }

  const baselineRun =
    baseline === undefined || baselineRunName === undefined
      ? undefined
      : await runLabs(baselineRunName, baseline, options.blocks, options.suite, 'baseline');
  const candidateRun =
    savedCandidate === undefined
      ? await runLabs(
          candidateRunName,
          candidate,
          options.blocks,
          options.suite,
          'candidate',
          options.profileTag,
          resolvedCpuProfileDirectory,
        )
      : await readLabsResult(resolve(labsResults, `${candidateRunName}.json`));
  if (options.profileTag !== undefined && labsRunCount(candidateRun) !== 1) {
    throw new Error(
      `Diagnostic profile tag ${options.profileTag} selected ${String(labsRunCount(candidateRun))} benchmarks; expected one`,
    );
  }
  if (options.suite === 'full' && options.files === undefined) {
    assertFullLabsCoverage(candidateRun, baselineRun, options.baselineAvailability);
  }

  let comparison: LabsComparison | undefined;
  if (baselineRunName !== undefined) {
    comparison = await compareRuns(baselineRunName, candidateRunName);
    await writeFile(resolve(output, 'comparison.json'), `${JSON.stringify(comparison, null, 2)}\n`);
  }

  if (packageLabsHarnessDigest() !== harnessDigest) throw new Error('Benchmark inputs changed during the run');
  await copyFile(resolve(labsResults, `${candidateRunName}.json`), resolve(output, 'candidate.json'));
  if (baselineRunName !== undefined) {
    await copyFile(resolve(labsResults, `${baselineRunName}.json`), resolve(output, 'baseline.json'));
  }
  await preserveInstall(candidate, 'candidate', output);
  if (baseline !== undefined) await preserveInstall(baseline, 'baseline', output);

  await writeFile(
    resolve(output, 'manifest.json'),
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        labsVersion,
        harnessDigest,
        blocks: options.blocks,
        suite: options.suite,
        baselineAvailability: options.baselineAvailability,
        baseline: baseline === undefined ? undefined : artifactIdentity(baseline),
        candidate: artifactIdentity(candidate),
        savedCandidate,
        ...(options.profileTag === undefined
          ? {}
          : {
              profiling: {
                label: 'diagnostic profiling; not a normal performance comparison',
                profileTag: options.profileTag,
                output: resolvedCpuProfileDirectory!,
              },
            }),
        comparison: comparison === undefined ? 'not requested' : 'comparison.json',
      },
      null,
      2,
    )}\n`,
  );
  if (comparison !== undefined && baseline !== undefined) {
    await publishSummary(comparison, baseline, candidate);
    const verdict = labsVerdict(comparison, options.warnSlowerPercent);
    process.stdout.write(verdict.commands);
    if (verdict.exitCode !== 0) process.exitCode = verdict.exitCode;
  }
  process.stdout.write(`Labs artifacts: ${output}\n`);
} catch (error) {
  await publishNotMeasured(error);
  throw error;
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}

/** The summary is a convenience view of finished results, so a failure here warns instead of failing the benchmark. */
async function publishSummary(
  comparison: LabsComparison,
  baseline: InstalledArtifact,
  candidate: InstalledArtifact,
): Promise<void> {
  try {
    const markdown =
      (options.savedCandidate === undefined
        ? ''
        : 'Candidate timings reuse a saved run; only the baseline was measured in this job. CPU model, architecture, Node version, suite, blocks and package digest match. Separate-run machine variability remains.\n\n') +
      renderLabsSummary({
        suite: options.suite,
        baseline: artifactLabel(baseline),
        candidate: artifactLabel(candidate),
        comparison,
        ...(options.warnSlowerPercent === undefined ? {} : { warnSlowerPercent: options.warnSlowerPercent }),
      });
    process.stdout.write(markdown);
    await writeLabsSummary(markdown, output, process.env);
  } catch (error) {
    process.stdout.write(`::warning::Labs job summary was not written: ${String(error)}\n`);
  }
}

/** A run that stopped early still reports, so that its missing numbers never read as no slowdown. */
async function publishNotMeasured(error: unknown): Promise<void> {
  const what = `${options.suite} suite${options.files === undefined ? '' : ` (${options.files.join(', ')})`}`;
  const reason = error instanceof Error ? error.message : String(error);
  process.stdout.write(workflowCommand('error', `Not measured: ${what}: ${reason}`));
  try {
    await writeLabsSummary(
      `## Package performance: ${what}\n\n**Not measured.**\n\n\`\`\`\n${reason}\n\`\`\`\n`,
      output,
      process.env,
    );
  } catch (summaryError) {
    process.stdout.write(workflowCommand('warning', `Labs job summary was not written: ${String(summaryError)}`));
  }
}

function artifactLabel(artifact: InstalledArtifact): string {
  return artifact.sha256 === undefined ? artifact.version : `${artifact.version} (${artifact.sha256.slice(0, 8)})`;
}

async function parseOptions(argv: readonly string[]): Promise<Options> {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === undefined || !name.startsWith('--') || value === undefined) {
      throw new Error('Arguments must be supplied as --name value pairs');
    }
    values.set(name.slice(2), value);
  }
  const suite = requirePackageLabsSuite(values.get('suite') ?? 'smoke');
  const baselineAvailability = values.get('baseline-availability') ?? 'complete';
  if (baselineAvailability !== 'complete' && baselineAvailability !== 'published-no-outlines') {
    throw new Error('--baseline-availability must be complete or published-no-outlines');
  }
  if (baselineAvailability !== 'complete' && !values.has('baseline')) {
    throw new Error('--baseline-availability requires --baseline');
  }
  const files = values.get('files')?.split(' ').filter(Boolean);
  if (files !== undefined && (suite !== 'full' || files.length === 0)) {
    throw new Error('--files names a part of --suite full');
  }
  const warnSlowerPercent = values.has('warn-slower-percent') ? Number(values.get('warn-slower-percent')) : undefined;
  if (warnSlowerPercent !== undefined && !(warnSlowerPercent > 0 && values.has('baseline'))) {
    throw new Error('--warn-slower-percent needs a positive percentage and --baseline');
  }
  if (baselineAvailability !== 'complete' && suite !== 'full') {
    throw new Error('--baseline-availability published-no-outlines requires --suite full');
  }
  const blocks = Number(values.get('blocks') ?? (suite === 'smoke' ? 4 : 8));
  if (!Number.isSafeInteger(blocks) || blocks < 2) throw new RangeError('--blocks must be an integer of at least 2');
  const profileTag = values.get('profile-tag');
  const cpuProfileOutput = values.get('cpu-profile-output');
  if ((profileTag === undefined) !== (cpuProfileOutput === undefined)) {
    throw new Error('--profile-tag and --cpu-profile-output must be provided together');
  }
  if (profileTag !== undefined && !/^@[^\s@]+$/u.test(profileTag)) {
    throw new Error('--profile-tag must be one @tag');
  }
  if (cpuProfileOutput !== undefined && cpuProfileOutput.trim().length === 0) {
    throw new Error('--cpu-profile-output must name a directory');
  }
  if (profileTag !== undefined && values.has('baseline')) {
    throw new Error('--baseline cannot be used with candidate-only diagnostic profiling');
  }
  if (profileTag !== undefined && values.has('saved-candidate')) {
    throw new Error('--saved-candidate cannot be used with diagnostic profiling');
  }
  return {
    candidate: values.get('candidate') ?? '@pmndrs/glyph@canary',
    blocks,
    output: values.get('output') ?? '.cache/labs-package',
    suite,
    baselineAvailability,
    ...(files === undefined ? {} : { files }),
    ...(warnSlowerPercent === undefined ? {} : { warnSlowerPercent }),
    ...(profileTag === undefined ? {} : { profileTag }),
    ...(cpuProfileOutput === undefined ? {} : { cpuProfileOutput }),
    ...(values.has('baseline') ? { baseline: values.get('baseline')! } : {}),
    ...(values.has('saved-candidate') ? { savedCandidate: values.get('saved-candidate')! } : {}),
  };
}

async function installArtifact(name: string, requested: string, root: string): Promise<InstalledArtifact> {
  const normalized = await normalizeSpec(requested);
  const adapters = options.suite === 'adapters';
  const installRoot = await installConsumer(
    resolve(root, name),
    `glyph-labs-${name}`,
    adapters ? installedAdapterDependencies(normalized.spec, 'pinned') : installedPackageDependencies(normalized.spec),
  );
  const packageRoot = resolve(installRoot, 'node_modules/@pmndrs/glyph');
  const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8')) as { version: string };
  const fiberV9 = adapters ? await installFiberLine(name, normalized.spec, root, 'v9') : undefined;
  return {
    installRoot,
    packageRoot,
    requested,
    version: manifest.version,
    ...(normalized.sha256 === undefined ? {} : { sha256: normalized.sha256 }),
    ...(fiberV9 === undefined ? {} : { fiberV9 }),
  };
}

async function installFiberLine(name: string, spec: string, root: string, fiber: AdapterFiberLine) {
  const installRoot = await installConsumer(
    resolve(root, `${name}-fiber-${fiber}`),
    `glyph-labs-${name}-fiber-${fiber}`,
    installedAdapterDependencies(spec, fiber),
  );
  return { installRoot, packageRoot: resolve(installRoot, 'node_modules/@pmndrs/glyph') };
}

async function installConsumer(
  installRoot: string,
  packageName: string,
  dependencies: Readonly<Record<string, string>>,
): Promise<string> {
  await mkdir(installRoot, { recursive: true });
  await writeFile(
    resolve(installRoot, 'package.json'),
    `${JSON.stringify({ name: packageName, private: true, type: 'module', dependencies }, null, 2)}\n`,
  );
  await writeFile(resolve(installRoot, consumerImportModule), consumerImportSource);
  await runPnpm(['install', '--ignore-scripts', '--config.confirmModulesPurge=false'], installRoot);
  return installRoot;
}

async function normalizeSpec(requested: string): Promise<{ readonly spec: string; readonly sha256?: string }> {
  if (requested.startsWith('workspace:'))
    throw new Error('Labs requires a packed or registry package, not workspace source');
  if (!requested.startsWith('.') && !requested.startsWith('/') && !requested.startsWith('file:')) {
    if (requested === '@pmndrs/glyph') return { spec: await resolveRegistryVersion('@pmndrs/glyph@latest') };
    const prefix = '@pmndrs/glyph@';
    if (!requested.startsWith(prefix)) {
      throw new Error(`Registry artifacts must identify @pmndrs/glyph: ${requested}`);
    }
    return { spec: await resolveRegistryVersion(requested) };
  }
  const candidate = resolve(process.cwd(), requested.replace(/^file:/u, ''));
  const info = await stat(candidate);
  let archive = candidate;
  if (info.isDirectory()) {
    const archives = (await readdir(candidate)).filter((entry) => entry.endsWith('.tgz'));
    if (archives.length !== 1) {
      throw new Error(`Artifact directory must contain exactly one .tgz file: ${candidate}`);
    }
    archive = resolve(candidate, archives[0]!);
  } else if (!candidate.endsWith('.tgz')) {
    throw new Error(`Package artifact must be a .tgz file: ${candidate}`);
  }
  const bytes = await readFile(archive);
  return { spec: `file:${archive}`, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function resolveRegistryVersion(requested: string): Promise<string> {
  const pnpm = process.env.npm_execpath;
  if (pnpm === undefined) throw new Error('Run this workflow through pnpm so it uses the repository-pinned pnpm');
  const registryOutput = await run(pnpm, ['view', requested, 'version', '--json'], workspaceRoot, true);
  const version: unknown = JSON.parse(registryOutput);
  if (typeof version !== 'string' || version.length === 0) {
    throw new Error(`npm did not resolve ${requested} to one exact version`);
  }
  return version;
}

/**
 * Labs exits non-zero when any benchmark check fails, after saving the result. A candidate must pass every check; a
 * baseline may fail checks for behavior it predates, and those workloads are reported as not comparable.
 */
async function runLabs(
  name: string,
  artifact: InstalledArtifact,
  blocks: number,
  suite: PackageLabsSuite,
  role: LabsResultRole,
  profileTag?: string,
  cpuProfileOutput?: string,
): Promise<unknown> {
  const selection =
    profileTag === undefined ? (suite === 'full' ? [(await fullSelection()).join(' ')] : [`@${suite}`]) : [profileTag];
  const resultPath = resolve(labsResults, `${name}.json`);
  // A result left by an earlier run under this name must never stand in for this one.
  await rm(resultPath, { force: true });
  try {
    await run(
      labsExecutable,
      [...selection, '--name', name, '--force', '--blocks', String(blocks)],
      benchesRoot,
      false,
      {
        GLYPH_LABS_PACKAGE_ROOT: artifact.packageRoot,
        GLYPH_LABS_FIBER_V9_PACKAGE_ROOT: artifact.fiberV9?.packageRoot,
        GLYPH_LABS_ARTIFACT_ROLE: role,
        GLYPH_LABS_FIXTURE_CACHE: resolve(temporaryRoot, 'fixtures'),
        GLYPH_LABS_CPU_PROFILE_OUTPUT: cpuProfileOutput,
      },
    );
  } catch (error) {
    if (role === 'candidate' || !(await exists(resultPath))) throw error;
  }
  const result = await readLabsResult(resultPath);
  acceptLabsResult(result, role);
  return result;
}

/** Labs still prints its report when it exits non-zero over a failed baseline case, which a comparison may contain. */
async function compareRuns(baselineName: string, candidateName: string): Promise<LabsComparison> {
  const report = await execute(labsExecutable, ['compare', baselineName, candidateName, '--json'], {
    cwd: benchesRoot,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { readonly stdout?: string }) => {
    if (error.stdout === undefined || error.stdout === '') throw error;
    return { stdout: error.stdout };
  });
  return JSON.parse(report.stdout) as LabsComparison;
}

/** Labs selects by file name when given names, so `full` names every bench file but the standalone suites'. */
async function fullSelection(): Promise<string[]> {
  const labels = (await readdir(labsBenchDirectory, { recursive: true })).filter((label) =>
    label.endsWith('.bench.ts'),
  );
  const files = await Promise.all(
    labels.sort().map(async (label) => ({
      label: label.replaceAll('\\', '/'),
      source: await readFile(resolve(labsBenchDirectory, label), 'utf8'),
    })),
  );
  const full = fullSuiteBenchFiles(files);
  if (options.files === undefined) return full;
  const unknown = options.files.filter((file) => !full.includes(file));
  if (unknown.length > 0) throw new Error(`Not a full-suite bench file: ${unknown.join(', ')}`);
  return [...options.files];
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(
    () => true,
    () => false,
  );
}

async function preserveInstall(artifact: InstalledArtifact, name: string, destination: string): Promise<void> {
  for (const [installRoot, prefix] of [
    [artifact.installRoot, name],
    ...(artifact.fiberV9 === undefined ? [] : [[artifact.fiberV9.installRoot, `${name}-fiber-v9`] as const]),
  ] as const) {
    await copyFile(resolve(installRoot, 'package.json'), resolve(destination, `${prefix}-package.json`));
    await copyFile(resolve(installRoot, 'pnpm-lock.yaml'), resolve(destination, `${prefix}-pnpm-lock.yaml`));
  }
}

function artifactIdentity(artifact: InstalledArtifact) {
  return {
    requested: artifact.requested,
    version: artifact.version,
    ...(artifact.sha256 === undefined ? {} : { sha256: artifact.sha256 }),
  };
}

function artifactRunName(role: 'baseline' | 'candidate', artifact: InstalledArtifact): string {
  const digest = artifact.sha256 === undefined ? '' : `-${artifact.sha256.slice(0, 8)}`;
  return `${role}-${artifact.version}${digest}`.replace(/[^a-zA-Z0-9._-]/gu, '-');
}

async function runPnpm(arguments_: readonly string[], cwd: string): Promise<void> {
  const pnpm = process.env.npm_execpath;
  if (pnpm === undefined) throw new Error('Run this workflow through pnpm so it uses the repository-pinned pnpm');
  await run(pnpm, arguments_, cwd);
}

async function run(
  command: string,
  arguments_: readonly string[],
  cwd: string,
  capture = false,
  environment: Readonly<Record<string, string | undefined>> = {},
): Promise<string> {
  return await new Promise((resolveRun, reject) => {
    const child = spawn(command, arguments_, {
      cwd,
      env: { ...process.env, ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let commandOutput = '';
    child.stdout.on('data', (chunk: Buffer) => {
      commandOutput += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      commandOutput += chunk.toString();
      process.stderr.write(chunk);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolveRun(capture ? commandOutput : '');
      else reject(new Error(`${basename(command)} exited with ${String(code)}`));
    });
  });
}
