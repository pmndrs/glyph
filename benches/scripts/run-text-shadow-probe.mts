/* @workflow { "name": "benchmark:text-shadow", "summary": "Verify that Three text with castShadow darkens a lit wall in the shape of its ink and is drawn once per light face by the shadow passes (Bitmap, MSDF and Slug; the TSL and the TypeGPU shader library; WebGPU and WebGL2; direct and indexed transforms; set on a Text or its TextGroup; caller materials that displace vertices or fade; style opacity around one half; MSDF outline and 2D drop shadow; an underline; lit from behind; spot and point lights; a variance shadow map), that a lit caller material with receiveShadow is shaded by another object, that texts sharing a draw keep that draw whichever of them cast or receive (every other text of a row, one alone, two formats in alternation) while only those texts shade the wall or are shaded, that text without the flags darkens nothing, and that the same judgement rejects a shadow drawn without glyph coverage.", "requirements": "Built Glyph runtime, the baked Inter Bitmap, MTSDF and Slug fixtures, and project Chromium with WebGPU and WebGL2. PORT and PORTLESS_URL are honoured when set. Optional --technique=<bitmap|mtsdf|slug>, --backend=<webgpu|webgl2>, --shaders=<stable|typegpu> and --case=<name> select a subset; --output=<directory> saves the idle and casting frame of every case as PNG.", "writes": "Optional external PNG frames; no repository files." } */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

import { launchProjectChromium } from './support/project-chromium.mts';

/** The browser probe's result shape; kept local so this Node script does not type-load browser modules. */
type TextShadowCase =
  | 'text'
  | 'group'
  | 'displaced'
  | 'opacity'
  | 'fade'
  | 'outline'
  | 'drop-shadow'
  | 'underline'
  | 'behind'
  | 'spot'
  | 'point'
  | 'vsm'
  | 'receive'
  | 'interleaved'
  | 'mixed'
  | 'receive-interleaved'
  | 'unmasked';
type Technique = 'bitmap' | 'mtsdf' | 'slug';
interface TextShadowResult {
  readonly backend: 'webgpu' | 'webgl2';
  readonly failures: readonly string[];
  readonly images: Readonly<{ idle: string; cast: string }> | undefined;
}

const port = process.env.PORT === undefined ? 0 : Number(process.env.PORT);
if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) throw new Error('PORT must be a valid TCP port');

const techniques = selection('--technique=', ['bitmap', 'mtsdf', 'slug'] as const);
const backends = selection('--backend=', ['webgpu', 'webgl2'] as const);
/** `stable` is `@pmndrs/glyph/three`; `typegpu` is the same renderer over the TypeGPU shader library. */
const shaderSets = selection('--shaders=', ['stable', 'typegpu'] as const);
const output = option('--output=');
const onlyCase = option('--case=');
/** Outline and 2D drop shadow are MSDF style effects; every other case runs on every technique. */
const cases = (
  [
    { scenario: 'text', transformMode: 'direct' },
    { scenario: 'text', transformMode: 'indexed' },
    { scenario: 'group', transformMode: 'indexed' },
    { scenario: 'displaced', transformMode: 'indexed' },
    { scenario: 'opacity', transformMode: 'indexed' },
    { scenario: 'fade', transformMode: 'indexed' },
    { scenario: 'outline', transformMode: 'indexed', techniques: ['mtsdf'] },
    { scenario: 'drop-shadow', transformMode: 'indexed', techniques: ['mtsdf'] },
    { scenario: 'underline', transformMode: 'indexed' },
    { scenario: 'behind', transformMode: 'indexed' },
    { scenario: 'spot', transformMode: 'indexed' },
    { scenario: 'point', transformMode: 'indexed' },
    { scenario: 'vsm', transformMode: 'indexed' },
    { scenario: 'receive', transformMode: 'indexed' },
    { scenario: 'interleaved', transformMode: 'indexed' },
    { scenario: 'mixed', transformMode: 'indexed' },
    { scenario: 'receive-interleaved', transformMode: 'indexed' },
    { scenario: 'unmasked', transformMode: 'indexed' },
  ] as const satisfies readonly {
    readonly scenario: TextShadowCase;
    readonly transformMode: 'direct' | 'indexed';
    readonly techniques?: readonly Technique[];
  }[]
).filter((candidate) => onlyCase === undefined || candidate.scenario === onlyCase);
if (cases.length === 0) throw new Error(`--case=${String(onlyCase)} is not a text shadow case`);

let server: ViteDevServer | undefined;
let browser: Awaited<ReturnType<typeof launchProjectChromium>> | undefined;
try {
  if (output !== undefined) await mkdir(output, { recursive: true });
  server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'warn',
    server: { host: '127.0.0.1', port, strictPort: port !== 0 },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('Vite did not publish its loopback TCP address');
  }
  const origin = process.env.PORTLESS_URL ?? `http://127.0.0.1:${String(address.port)}`;
  browser = await launchProjectChromium({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  });
  let passed = 0;
  let rejected = 0;
  for (const shaders of shaderSets) {
    for (const backend of backends) {
      for (const technique of techniques) {
        for (const selected of cases) {
          const { scenario, transformMode } = selected;
          if ('techniques' in selected && !selected.techniques.some((value) => value === technique)) continue;
          const page = await browser.newPage({ ignoreHTTPSErrors: origin.startsWith('https:') });
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          page.on('console', (message) => {
            if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
          });
          try {
            await page.goto(`${origin}/text-shadow-probe.html?shaders=${shaders}`, { waitUntil: 'domcontentloaded' });
            const result: TextShadowResult = await page.evaluate(
              async ({ selectedBackend, selectedTechnique, selectedMode, selectedCase, capture }) => {
                const probePath = '/src/benchmark/targets/conformance/text-shadow-probe.ts';
                const response = await fetch(probePath);
                if (!response.ok) {
                  throw new Error(
                    `probe module HTTP ${String(response.status)}: ${(await response.text()).slice(0, 500)}`,
                  );
                }
                const module = await import(/* @vite-ignore */ probePath);
                return module.probeTextShadow(selectedBackend, selectedTechnique, selectedMode, selectedCase, capture);
              },
              {
                selectedBackend: backend,
                selectedTechnique: technique,
                selectedMode: transformMode,
                selectedCase: scenario,
                capture: output !== undefined,
              },
            );
            const { images, ...summary } = result;
            const name = `${shaders}-${backend}-${technique}-${transformMode}-${scenario}`;
            if (errors.length > 0) throw new Error(`${name} browser errors: ${errors.join(' | ')}`);
            if (result.backend !== backend) throw new Error(`requested ${backend} but rendered ${result.backend}`);
            if (output !== undefined && images !== undefined) {
              for (const [state, url] of Object.entries(images)) {
                await writeFile(
                  resolve(output, `${name}-${state}.png`),
                  Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'),
                );
              }
            }
            process.stdout.write(`${JSON.stringify({ shaders, ...summary })}\n`);
            if (scenario === 'unmasked') {
              // The negative control: a shadow drawn without coverage must not pass as a shadow of the ink.
              if (!result.failures.some((failure) => failure.startsWith('the shadow overlaps'))) {
                throw new Error(`${name}: the judgement accepted a shadow drawn without glyph coverage`);
              }
              rejected += 1;
            } else {
              if (result.failures.length > 0) throw new Error(`${name}: ${result.failures.join('; ')}`);
              passed += 1;
            }
          } finally {
            await page.close();
          }
        }
      }
    }
  }
  process.stdout.write(
    `text-shadow: ${String(passed)} cases passed, ${String(rejected)} uncovered controls rejected\n`,
  );
} finally {
  await browser?.close();
  await server?.close();
}

function option(prefix: string): string | undefined {
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function selection<const Value extends string>(prefix: string, all: readonly Value[]): readonly Value[] {
  const selected = option(prefix);
  if (selected === undefined) return all;
  const match = all.find((value) => value === selected);
  if (match === undefined) throw new Error(`${prefix}${selected} is not one of ${all.join(', ')}`);
  return [match];
}
