/* @workflow { "name": "benchmark:frustum-culling", "summary": "Prove automatic Three frustum culling renders identically to unculled draws (Bitmap, MSDF effects, Slug; edges, shear, grazing perspective, edits, removal, detached glyphs, second pass, bounds retained across same-count and length-changing edits, mounts, removals, reorders and opt-outs with a stale-bound negative control for each, caller materials culled by declared padding with an undersized-padding negative control, frustumCulled: false materials, and Three's frustumCulled = false on Text, TextGroup and Glyphs), run an R3F lifecycle scene through Fiber's own frame loop (off-screen mount, entry, off-screen edit, re-entry, TextGroup unmount beside siblings, canvas unmount with renderer disposal and remount) and time many mostly off-screen labels with culling on and off. --cost instead times publication and frames on all-, mostly-, barely- and never-visible scenes and one large text (steady, edits in and out of view, camera moves, reorder, mount/unmount) with culling on, unculled, and opted out per TextGroup and per material, interleaved over rounds.", "requirements": "Built Glyph, the workspace React Three Fiber, project Chromium with WebGPU and WebGL2, and the Inter Bitmap, MTSDF and Slug fixtures. Optional --labels=<n> and --samples=<n> size the timing scene (with --cost: --labels defaults to 1000, --samples=<even n> per workload per round, --rounds=<n>); --output=<path> saves the raw report; --software-gpu selects SwiftShader (compatibility evidence only).", "writes": "Optional external JSON report; no tracked artifacts." } */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

import type {
  CostCell,
  FrustumCullingCostReport,
  FrustumCullingReport,
  TimingWorkload,
} from '../src/frustum-culling-contract.ts';

import { launchProjectChromium } from './support/project-chromium.mts';

const softwareGpu = process.argv.includes('--software-gpu');
const output = option('--output=');
const costMode = process.argv.includes('--cost');
const labels = option('--labels=') ?? (costMode ? '1000' : '2000');
const samples = option('--samples=') ?? (costMode ? '8' : '40');
const rounds = option('--rounds=') ?? '6';
if (costMode && Number(samples) % 2 !== 0)
  throw new Error('--cost needs an even --samples: each pair restores the scene');
let server: ViteDevServer | undefined;
let browser: Awaited<ReturnType<typeof launchProjectChromium>> | undefined;
try {
  server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'error',
    optimizeDeps: { entries: ['frustum-culling.html'] },
    server: {
      host: process.env.HOST ?? '127.0.0.1',
      port: process.env.PORT === undefined ? 0 : Number(process.env.PORT),
      strictPort: process.env.PORT !== undefined,
    },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (address === undefined || address === null || typeof address === 'string') throw new Error('missing Vite address');
  const origin = process.env.PORTLESS_URL ?? `http://127.0.0.1:${String(address.port)}`;
  browser = await launchProjectChromium({
    headless: true,
    args: [
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-webgpu',
      ...(softwareGpu
        ? [
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--use-webgpu-adapter=swiftshader',
          ]
        : []),
    ],
  });
  await (costMode ? runCost(origin) : runProof(origin));
} finally {
  await browser?.close();
  await server?.close();
}

/** The parity proof on every backend and transform mode, with the R3F lane and the mostly off-screen timing. */
async function runProof(origin: string): Promise<void> {
  const reports: FrustumCullingReport[] = [];
  for (const backend of ['webgpu', 'webgl2'] as const) {
    for (const transforms of ['indexed', 'direct'] as const) {
      // The page resolves after its last GPU readback or timestamp resolution; no frame count or sleep decides success.
      const report = await evaluate<FrustumCullingReport>(
        `${origin}/frustum-culling.html?backend=${backend}&transforms=${transforms}&labels=${labels}&samples=${samples}`,
        'frustumCullingReady',
      );
      if (report.backend !== backend || report.transformMode !== transforms) throw new Error('backend/mode mismatch');
      reports.push(report);
      const culledCases = report.cases.filter((entry) => entry.culledDraws > 0).length;
      process.stdout.write(
        `${backend}/${transforms}: ${String(report.cases.length)} identical cases (${String(culledCases)} with culled draws); negative control detected\n`,
      );
      const required = report.staleBounds.filter((control) => control.required);
      process.stdout.write(
        `  retained bounds: ${String(report.staleBounds.length)} changes identical; with each draw's bound from before ` +
          `the change, ${String(required.length)} required controls changed pixels\n`,
      );
      for (const control of report.staleBounds) {
        process.stdout.write(
          `    ${control.name}: stale bound changed ${String(control.staleChannels)} channels` +
            `${control.required ? '' : ' (not required: no draw in view keeps a wrong bound here)'}\n`,
        );
      }
      const { materialCulling: material, optOut } = report;
      process.stdout.write(
        `  caller material: undeclared displacement culled with its source ${String(material.undeclaredPops)}; ` +
          `${String(material.paddedCases)} identical cases with declared padding; half padding changed ` +
          `${String(material.undersizedPaddingChannels)} channels (negative control); frustumCulled: false never culled ` +
          `${String(material.neverCulled)}\n` +
          `  frustumCulled = false off screen, draw calls kept: batched member ${String(optOut.memberCalls)}, ` +
          `standalone ${String(optOut.standaloneCalls)}, group ${String(optOut.groupCalls)}, ` +
          `detached glyphs ${String(optOut.glyphsCalls)}\n`,
      );
      const r3f = report.r3fLifecycle;
      process.stdout.write(
        `  r3f lifecycle (${r3f.backend}): ${String(r3f.cases.length)} identical cases; renderer disposed on unmount ` +
          `${String(r3f.rendererDisposed)}; Glyph root released ${String(r3f.rootReleased)}\n`,
      );
      for (const entry of r3f.cases) {
        process.stdout.write(
          `    ${entry.name}: calls ${String(entry.unculledCalls)} -> ${String(entry.culledCalls)}, lit ${String(entry.litChannels)}\n`,
        );
      }
      for (const workload of report.timings) process.stdout.write(`  ${summarize(workload)}\n`);
    }
  }
  await save({ capturedAt: new Date().toISOString(), chromium: browser!.version(), softwareGpu, reports });
}

/** Culling's cost and saving on every backend and transform mode; each page asserts its lanes' pixels match. */
async function runCost(origin: string): Promise<void> {
  const reports: FrustumCullingCostReport[] = [];
  for (const backend of ['webgpu', 'webgl2'] as const) {
    for (const transforms of ['indexed', 'direct'] as const) {
      const report = await evaluate<FrustumCullingCostReport>(
        `${origin}/frustum-culling.html?mode=cost&backend=${backend}&transforms=${transforms}&labels=${labels}&rounds=${rounds}&samples=${samples}`,
        'frustumCullingCostReady',
      );
      if (report.backend !== backend || report.transformMode !== transforms) throw new Error('backend/mode mismatch');
      reports.push(report);
      process.stdout.write(
        `${backend}/${transforms} (cross-origin isolated ${String(report.crossOriginIsolated)}): ` +
          `${String(report.parity.length)} scenes identical in every lane\n`,
      );
      for (const cell of report.cells) process.stdout.write(`  ${summarizeCost(cell)}\n`);
    }
  }
  await save({ capturedAt: new Date().toISOString(), chromium: browser!.version(), softwareGpu, reports });
}

async function save(report: object): Promise<void> {
  if (output === undefined) return;
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`Raw report: ${output}\n`);
}

/** Loads one page and resolves its report promise; any page or console error fails the run. */
async function evaluate<Report>(url: string, global: string): Promise<Report> {
  const page = await browser!.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(url);
  await page.waitForFunction((name) => (window as unknown as Record<string, unknown>)[name] !== undefined, global);
  const report = (await page.evaluate(
    (name) => (window as unknown as Record<string, unknown>)[name],
    global,
  )) as Report;
  await page.close();
  if (errors.length !== 0) throw new Error(`${url}: ${errors.join(' | ')}`);
  return report;
}

/** Medians over every sample, and the range of per-round medians of publish + render as the spread. */
function summarizeCost(cell: CostCell): string {
  const total = (sample: CostCell['samples'][number]) => sample.publishMs + sample.renderMs;
  const byRound = new Map<number, number[]>();
  for (const sample of cell.samples) byRound.set(sample.round, [...(byRound.get(sample.round) ?? []), total(sample)]);
  const roundMedians = [...byRound.values()].map(median);
  const gpu = cell.samples.map((sample) => sample.gpuMs).filter((value): value is number => value !== null);
  const ms = (value: number) => value.toFixed(3);
  return (
    `${cell.scene} | ${cell.lane} | ${cell.workload}: calls ${String(median(cell.samples.map((sample) => sample.calls)))}, ` +
    `publish ${ms(median(cell.samples.map((sample) => sample.publishMs)))}, ` +
    `render ${ms(median(cell.samples.map((sample) => sample.renderMs)))}, ` +
    `total ${ms(median(cell.samples.map(total)))} [rounds ${ms(Math.min(...roundMedians))}-${ms(Math.max(...roundMedians))}], ` +
    `gpu ${gpu.length === 0 ? 'n/a' : ms(median(gpu))}`
  );
}

function summarize(workload: TimingWorkload): string {
  const pick = (culling: boolean, key: 'publishMs' | 'renderMs' | 'gpuMs' | 'calls') =>
    median(
      workload.samples
        .filter((sample) => sample.culling === culling)
        .map((sample) => sample[key])
        .filter((value): value is number => value !== null),
    );
  const cell = (key: 'publishMs' | 'renderMs' | 'gpuMs') =>
    `${key} ${pick(false, key).toFixed(3)} -> ${pick(true, key).toFixed(3)}`;
  return `${workload.name} (${String(workload.labels)} labels, ${String(workload.onScreenLabels)} on screen): calls ${String(
    pick(false, 'calls'),
  )} -> ${String(pick(true, 'calls'))}, ${cell('publishMs')}, ${cell('renderMs')}, ${cell('gpuMs')}`;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function option(prefix: string): string | undefined {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}
