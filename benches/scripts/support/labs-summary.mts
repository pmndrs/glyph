import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { fullLabsCaseCount } from './labs-result.mts';
import { isFullShard } from './package-labs-suite.mts';

/** A judged case: `change` and `ci` are fractions, positive when the candidate is slower. */
export interface LabsRow {
  readonly name: string;
  readonly verdict: 'faster' | 'slower' | 'neutral' | 'inconclusive';
  readonly change: number;
  readonly ci: readonly [low: number, high: number];
  readonly p: number;
  readonly minDetectableChange: number;
  readonly baselineP50Ns: number;
  readonly candidateP50Ns: number;
  readonly warnings?: readonly string[];
}

export interface LabsUntimed {
  readonly name: string;
  readonly verdict: 'changed' | 'failed' | 'skipped' | 'missing';
  readonly reason: string;
}

/** What `labs compare <baseline> <candidate> --json` prints. */
export interface LabsComparison {
  readonly outcome: 'passed' | 'incomplete' | 'slower' | 'failed';
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
  readonly benches: readonly (LabsRow | LabsUntimed)[];
}

export interface LabsSummaryInput {
  readonly suite: string;
  readonly baseline: string;
  readonly candidate: string;
  readonly comparison: LabsComparison;
  /** Name the benches slower than this percentage above the tables. */
  readonly warnSlowerPercent?: number;
}

export function renderLabsSummary(input: LabsSummaryInput): string {
  const { suite, baseline, candidate, comparison, warnSlowerPercent } = input;
  const rows = comparison.benches.filter((bench): bench is LabsRow => 'change' in bench);
  const untimed = comparison.benches.filter((bench): bench is LabsUntimed => !('change' in bench));
  const ranked = (verdict: LabsRow['verdict']) =>
    rows.filter((row) => row.verdict === verdict).sort((a, b) => b.change - a.change);
  const [slower, faster] = [ranked('slower'), ranked('faster')];
  const [inconclusive, neutral] = [ranked('inconclusive'), ranked('neutral')];
  const changed = [...slower, ...faster];
  const unanswered = labsUnanswered(comparison);
  const warnings = [
    ...(warnSlowerPercent === undefined ? [] : labsSlowdowns(comparison, warnSlowerPercent)),
    ...labsNotMeasured(comparison).errors,
    ...(unanswered === undefined ? [] : [unanswered]),
    ...comparison.failures.map((failure) => `Not compared: ${failure}`),
    ...comparison.warnings,
  ];
  const lines = [
    `## Package performance: \`${suite}\` suite`,
    '',
    `${faster.length} faster · ${slower.length} slower · ${neutral.length} neutral · ${inconclusive.length} inconclusive · ${untimed.length} skipped · outcome: ${comparison.outcome}`,
    '',
    `Baseline \`${baseline}\` → candidate \`${candidate}\``,
    '',
    ...warnings.map((warning) => `> ⚠ ${warning}`),
    ...(warnings.length === 0 ? [] : ['']),
  ];
  lines.push(...latencyDistribution(rows));
  if (rows.length > 0) lines.push(...forestPlot([...changed, ...inconclusive, ...neutral]), '');
  if (rows.length === 0) lines.push('**Not measured:** no bench could be compared.', '');
  else if (changed.length > 0) {
    lines.push(...table(changed.map((row) => cells(row, row.verdict === 'slower' ? '🔴 slower' : '🟢 faster'))), '');
  } else if (neutral.length === comparison.benches.length && comparison.failures.length === 0) {
    lines.push(`All ${rows.length} compared benches are neutral.`, '');
  } else {
    lines.push(
      `No bench with a verdict is faster or slower; ${neutral.length} of ${comparison.benches.length} are neutral.`,
      '',
    );
  }
  const rest = [
    ...inconclusive.map((row) => cells(row, `inconclusive, resolves ±${percent(row.minDetectableChange)}`)),
    ...neutral.map((row) => cells(row, 'neutral')),
    ...untimed.map(({ verdict, name, reason }) => [
      `${verdict}: ${escapeCell(reason)}`,
      escapeCell(name),
      ...Array<string>(6).fill(''),
    ]),
  ];
  const caveats = [...changed, ...inconclusive, ...neutral].flatMap(({ name, warnings: notes = [] }) =>
    notes.map((note) => `- ${name}: ${note}`),
  );
  lines.push(
    `<details><summary>${inconclusive.length} inconclusive, ${neutral.length} neutral, ${untimed.length} skipped</summary>`,
    '',
    ...(rest.length === 0 ? ['Nothing else was compared.'] : table(rest)),
    ...(caveats.length === 0 ? [] : ['', 'Labs sampling warnings:', '', ...caveats]),
    '',
    '</details>',
    '',
  );
  return lines.join('\n');
}

/** The benches Labs calls slower by more than `limit` percent. A slowdown is reported; it never fails a run. */
export function labsSlowdowns({ benches }: LabsComparison, limit: number): readonly string[] {
  return benches.flatMap((bench) =>
    bench.verdict === 'slower' && bench.change * 100 > limit
      ? [`${bench.name} is ${percent(bench.change)} slower (limit ${limit}%)`]
      : [],
  );
}

/**
 * What left the comparison incomplete beyond single benches. `errors` fail the run: nothing was compared, or the
 * candidate failed a case. `gaps` are what Labs says it did not compare.
 */
export function labsNotMeasured({ benches, failures, warnings }: LabsComparison): {
  readonly errors: readonly string[];
  readonly gaps: readonly string[];
} {
  const errors = benches.flatMap((bench) =>
    'reason' in bench && failedCandidate(bench) ? [`${bench.name} was not measured: ${bench.reason}`] : [],
  );
  if (!benches.some((bench) => 'change' in bench)) {
    const notes = [...failures, ...warnings];
    errors.unshift(`Not measured: nothing was compared${notes.length === 0 ? '' : `: ${notes.join('; ')}`}`);
  }
  return { errors, gaps: failures.map((failure) => `Not compared: ${failure}`) };
}

/**
 * Names every bench without an answer on its speed, whether inconclusive, skipped, missing, changed or failed on the
 * baseline. None of these is a slowdown, and none of them may read as its absence.
 */
export function labsUnanswered({ benches }: LabsComparison): string | undefined {
  const named = benches.flatMap((bench) => {
    if (bench.verdict === 'inconclusive') return [`${bench.name} (±${percent(bench.minDetectableChange)})`];
    if ('change' in bench || failedCandidate(bench)) return [];
    return [`${bench.name} (${bench.verdict === 'failed' ? 'failed on the baseline' : bench.verdict})`];
  });
  return named.length === 0
    ? undefined
    : `No answer for ${named.length} of ${benches.length} benches: ${named.join(', ')}`;
}

function failedCandidate(bench: LabsRow | LabsUntimed): boolean {
  return 'reason' in bench && bench.verdict === 'failed' && bench.reason.includes('candidate ✦');
}

/** One workflow command line; its data may not carry `%`, CR or LF unescaped. */
export function workflowCommand(command: 'error' | 'notice' | 'warning', message: string): string {
  return `::${command}::${message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}\n`;
}

/** What a finished comparison says to the run: its annotations, and the exit code. */
export function labsVerdict(
  comparison: LabsComparison,
  warnSlowerPercent?: number,
): { readonly commands: string; readonly exitCode: 0 | 1 } {
  const slowdowns = warnSlowerPercent === undefined ? [] : labsSlowdowns(comparison, warnSlowerPercent);
  const { errors, gaps } = labsNotMeasured(comparison);
  const unanswered = labsUnanswered(comparison);
  return {
    // Slowdowns first: GitHub annotates only the first few warnings of a step.
    commands: [
      ...[...slowdowns, ...gaps].map((message) => workflowCommand('warning', message)),
      ...errors.map((message) => workflowCommand('error', message)),
      ...(unanswered === undefined ? [] : [workflowCommand('notice', unanswered)]),
    ].join(''),
    exitCode: errors.length === 0 ? 0 : 1,
  };
}

/**
 * One report over the planned shards of a run, from `<directory>/<shard>/`. What was not measured and the slowdowns
 * come first, so truncating the report cannot hide either. A shard with a comparison has annotated its own errors, but no
 * shard can see that the shards of a full plan hold fewer cases than `full` does, so that is checked here. `exitCode` is 1
 * when a shard or a case is missing.
 */
export async function renderShardReports(input: {
  readonly shards: readonly { readonly name: string; readonly files: string }[];
  readonly directory: string;
  readonly warnSlowerPercent?: number;
}): Promise<{ readonly markdown: string; readonly commands: string; readonly exitCode: 0 | 1 }> {
  const { directory, warnSlowerPercent } = input;
  const read = async (path: string) => {
    try {
      return await readFile(resolve(directory, path), 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const missing: string[] = [];
  const unmeasured: string[] = [];
  const slowdowns: string[] = [];
  const unanswered: string[] = [];
  const summaries: string[] = [];
  const fullPlan: LabsComparison[] = [];
  for (const { name, files } of input.shards) {
    const comparison = await read(`${name}/comparison.json`);
    const summary = await read(`${name}/summary.md`);
    if (comparison === undefined) {
      missing.push(`shard ${name} has no comparison${files === '' ? '' : `: ${files.replaceAll(' ', ', ')}`}`);
    } else {
      const compared = JSON.parse(comparison) as LabsComparison;
      if (isFullShard({ name })) fullPlan.push(compared);
      unmeasured.push(...labsNotMeasured(compared).errors.map((error) => `shard ${name}: ${error}`));
      if (warnSlowerPercent !== undefined) slowdowns.push(...labsSlowdowns(compared, warnSlowerPercent));
      const open = labsUnanswered(compared);
      if (open !== undefined) unanswered.push(`shard ${name}: ${open}`);
    }
    if (summary !== undefined) summaries.push(summary);
  }
  const planned = input.shards.filter(isFullShard).length;
  // A shard without a comparison is already named, and takes its cases with it.
  if (planned > 0 && fullPlan.length === planned) missing.push(...casesShort(fullPlan));
  const notes = [
    ...[...missing, ...unmeasured].map((note) => `**Not measured:** ${note}`),
    ...slowdowns,
    ...unanswered,
  ];
  return {
    markdown: [...notes.map((note) => `> ⚠ ${note}`), ...(notes.length === 0 ? [] : ['']), ...summaries].join('\n'),
    commands: missing.map((note) => workflowCommand('error', `Not measured: ${note}`)).join(''),
    exitCode: missing.length === 0 ? 0 : 1,
  };
}

/**
 * Says how many cases of `full` the candidate did not run across its shards. A baseline that lacks a case, such as the
 * published outlines, takes nothing from the candidate. The names are known for cases the baseline still has.
 */
function casesShort(comparisons: readonly LabsComparison[]): readonly string[] {
  const benches = comparisons.flatMap((comparison) => comparison.benches);
  const baselineOnly = (bench: (typeof benches)[number]) =>
    bench.verdict === 'missing' && bench.reason === 'only in baseline';
  // A worker that died is listed as a failed case named `worker`; it is not one of the suite's.
  const ran = benches.filter(
    (bench) => !baselineOnly(bench) && !(bench.verdict === 'failed' && bench.name === 'worker'),
  );
  const short = fullLabsCaseCount - ran.length;
  if (short <= 0) return [];
  const names = benches.filter(baselineOnly).map((bench) => bench.name);
  return [
    `${short} of ${fullLabsCaseCount} full-suite cases ran in no shard${names.length === 0 ? '' : `: ${names.join(', ')}`}`,
  ];
}

/** Appends the summary to the Actions job summary when one exists, and always writes `summary.md` under `output`. */
export async function writeLabsSummary(
  markdown: string,
  output: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  await writeFile(resolve(output, 'summary.md'), markdown);
  const jobSummary = environment.GITHUB_STEP_SUMMARY;
  if (jobSummary !== undefined && jobSummary !== '') await appendFile(jobSummary, `${markdown}\n`);
}

function cells(row: LabsRow, status: string): readonly string[] {
  const { baselineP50Ns: baseline, candidateP50Ns: candidate, ci } = row;
  return [
    status,
    escapeCell(row.name),
    duration(baseline),
    duration(candidate),
    milliseconds(candidate - baseline, true),
    signed(row.change),
    probability(row.p),
    `${signed(ci[0]).slice(0, -1)}..${signed(ci[1])}`,
  ];
}

function table(body: readonly (readonly string[])[]): readonly string[] {
  const header = ['status', 'bench', 'baseline', 'candidate', 'Δ time', 'Δ p50', 'p', '95% CI'];
  const row = (values: readonly string[]) => `| ${values.join(' | ')} |`;
  return [row(header), row(header.map(() => '---')), ...body.map(row)];
}

/** Summarizes only comparable rows; a workload median is not a frame time or an application-weighted score. */
function latencyDistribution(rows: readonly LabsRow[]): readonly string[] {
  if (rows.length === 0) return [];
  const baselineTimes = rows.map((row) => row.baselineP50Ns);
  const candidateTimes = rows.map((row) => row.candidateP50Ns);
  return [
    `Latency distribution across ${rows.length} comparable workload p50s. Each workload counts once; these are not frame times.`,
    '',
    '| statistic | baseline | candidate |',
    '| --- | ---: | ---: |',
    `| Median workload p50 | ${milliseconds(median(baselineTimes))} | ${milliseconds(median(candidateTimes))} |`,
    ...[1, 2, 3].map(
      (limit) =>
        `| Workloads ≤${String(limit)} ms | ${baselineTimes.filter((time) => time <= limit * 1e6).length} | ${candidateTimes.filter((time) => time <= limit * 1e6).length} |`,
    ),
    `| Workloads >3 ms | ${baselineTimes.filter((time) => time > 3e6).length} | ${candidateTimes.filter((time) => time > 3e6).length} |`,
    '',
    'Largest candidate workloads (including neutral results):',
    '',
    '| workload | baseline | candidate | Δ time |',
    '| --- | ---: | ---: | ---: |',
    ...rows
      .toSorted((left, right) => right.candidateP50Ns - left.candidateP50Ns)
      .slice(0, 5)
      .map(
        ({ name, baselineP50Ns: baseline, candidateP50Ns: candidate }) =>
          `| ${escapeCell(name)} | ${duration(baseline)} | ${duration(candidate)} | ${milliseconds(candidate - baseline, true)} |`,
      ),
    '',
  ];
}

function duration(nanoseconds: number): string {
  const [scale, unit] =
    nanoseconds < 1e3 ? [1, 'ns'] : nanoseconds < 1e6 ? [1e3, 'µs'] : nanoseconds < 1e9 ? [1e6, 'ms'] : [1e9, 's'];
  return `${(nanoseconds / scale).toFixed(2)}${unit}`;
}

function median(values: readonly number[]): number {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0 ? (ordered[middle - 1]! + ordered[middle]!) / 2 : ordered[middle]!;
}

function milliseconds(nanoseconds: number, includeSign = false): string {
  const digits = nanoseconds !== 0 && Math.abs(nanoseconds) < 1000 ? 6 : 3;
  return `${includeSign && nanoseconds > 0 ? '+' : ''}${(nanoseconds / 1e6).toFixed(digits)}ms`;
}

const plotWidth = 31;
/** The name column fits the longest name between these bounds; longer names are shortened in the middle. */
const plotNameWidths = { min: 24, max: 60 } as const;
/** The axis, in percent, never reaches past this, so one noisy bench cannot flatten the others; its interval ends in an arrow. */
const plotLimitCap = 50;
/** GitHub colours `-` lines red, `+` green and `!` orange inside a diff block, so the prefix carries the verdict. */
const plotPrefix = { slower: '-', faster: '+', inconclusive: '!', neutral: ' ' } as const;

/**
 * A forest plot in a `diff` block, like the Labs terminal report: each bench's change (●) inside its 95% confidence
 * interval (├─┤), against a zero line, with p. GitHub colours every row but the neutral ones. Plain text, so it renders
 * for fork pull requests too.
 */
function forestPlot(rows: readonly LabsRow[]): readonly string[] {
  const extent = Math.max(...rows.flatMap((row) => row.ci.map((bound) => Math.abs(bound * 100))));
  const limit = Math.max(5, Math.ceil(Math.min(extent, plotLimitCap) / 5) * 5);
  const column = (value: number) =>
    Math.round(((Math.max(-limit, Math.min(limit, value)) + limit) / (2 * limit)) * (plotWidth - 1));
  const zero = column(0);
  const prefix = sharedWordPrefix(rows.map((row) => row.name));
  const label = (name: string) => (prefix === '' ? name : `…${name.slice(prefix.length)}`);
  const nameWidth = Math.min(
    plotNameWidths.max,
    Math.max(plotNameWidths.min, ...rows.map((row) => label(row.name).replace(/\s+/gu, ' ').trim().length)),
  );
  const indent = ' '.repeat(nameWidth + 2);
  const header = `  ${indent}${'faster ◀'.padEnd(zero)}┊${'▶ slower'.padStart(plotWidth - zero - 1)}    Δ p50      p`;
  const body = rows.map((row) => {
    const [low, high, change] = [row.ci[0], row.ci[1], row.change].map((value) => value * 100) as [
      number,
      number,
      number,
    ];
    const track: string[] = Array.from({ length: plotWidth }, (_, at) => (at === zero ? '┊' : ' '));
    const from = column(low);
    const to = column(high);
    for (let at = from; at <= to; at += 1) track[at] = at === zero ? '┼' : '─';
    // Anything past the capped axis draws as an arrow at that edge, so it never reads as the edge value.
    if (low >= -limit && low <= limit) track[from] = '├';
    if (high >= -limit && high <= limit) track[to] = '┤';
    if (low < -limit) track[0] = '◀';
    if (high > limit) track[plotWidth - 1] = '▶';
    if (Math.abs(change) <= limit) track[column(change)] = '●';
    return `${plotPrefix[row.verdict]} ${fit(label(row.name), nameWidth)}  ${track.join('')}  ${signed(row.change).padStart(7)}  ${probability(row.p).padStart(5)}`;
  });
  const axis = Array.from({ length: plotWidth }, (_, at) =>
    at === 0 ? '└' : at === plotWidth - 1 ? '┘' : at === zero ? '┴' : '─',
  );
  const ticks = `${`-${String(limit)}%`.padEnd(zero)}0${`+${String(limit)}%`.padStart(plotWidth - zero - 1)}`;
  return [
    ...(prefix === '' ? [] : [`Every bench below starts with “${prefix.trimEnd()}”.`, '']),
    '```diff',
    header,
    ...body,
    `  ${indent}${axis.join('')}`,
    `  ${indent}${ticks}`,
    '```',
  ];
}

/** The leading whole words every name shares, when there are several names and the words are worth hoisting. */
function sharedWordPrefix(names: readonly string[]): string {
  if (names.length < 2) return '';
  const words = names.map((name) => name.split(' '));
  let shared = 0;
  while (words.every((list) => list.length > shared + 1 && list[shared] === words[0]![shared])) shared += 1;
  const prefix = words[0]!.slice(0, shared).join(' ');
  return prefix.length >= 12 ? `${prefix} ` : '';
}

/** Bench names often share a long prefix, so a long name keeps its start and its distinguishing end. */
function fit(name: string, width: number): string {
  const flat = name.replace(/\s+/gu, ' ').trim();
  if (flat.length <= width) return flat.padEnd(width);
  const head = Math.ceil((width - 1) * 0.55);
  return `${flat.slice(0, head).trimEnd()}…${flat.slice(flat.length - (width - 1 - head)).trimStart()}`.padEnd(width);
}

function escapeCell(value: string): string {
  return value.replace(/\|/gu, '\\|');
}

function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function signed(fraction: number): string {
  return `${fraction > 0 ? '+' : ''}${percent(fraction)}`;
}

function probability(p: number): string {
  return p < 0.001 ? '<.001' : p.toFixed(3).replace(/^0/u, '');
}
