import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

import {
  createFontBaker,
  FONT_BAKER_VERSION,
  type FontBakeDescriptor,
  type FontInspection,
  type PreparedFontReport,
  type UnicodeRange,
} from '../font-baker/index.js';
import { FONT_PROGRAM_VERSION } from '../font-baker/contract.js';
import { fontBakerWasmUrl } from '../font-baker/wasm-url.js';
import { validateFontArtifact } from '../font-baker/validator.js';

export {
  FontBakeError,
  createFontBaker,
  createFontBakerFromInstance,
  type FontBakeCore,
  type FontBakeDescriptor,
  type FontBakeRequest,
  type FontBakeResult,
  type FontBakerWasmSource,
  type SerializedBakeError,
} from '../font-baker/index.js';
export { fontBakerWasmUrl } from '../font-baker/wasm-url.js';
export {
  validateFontArtifact,
  FontArtifactValidationError,
  type FontArtifactValidationIssue,
  type KhronosValidationMessage,
  type KhronosValidationReport,
  type ValidatedFontArtifact,
} from '../font-baker/validator.js';

import type { BakeArtifact, BakeWarning, FontPayloadReport, RasterBakePlan, RasterBakerModule } from '../bake.js';
import type { JsonValue } from '../raster.js';
import type { Fingerprint } from '../identity.js';
import type {
  DiscoveryDiagnostic,
  DiscoveredFontDefinition,
  DiscoveryOptions,
  ResolvedRasterBaker,
} from '../discovery.js';
import { fontBakeDescriptor } from '../internal/core-bake-policy.js';
import { bakeFontPipeline } from '../internal/font-bake-pipeline.js';
import { prepareBakeSource } from '../internal/bake-source.js';
import { NodeBakeError } from '../internal/node-bake-error.js';
import { compressRasterPlans, normalizeCompression, payloadsDecompress, type Compression } from './raster-compress.js';
import { assertDistinctInputOutputs, publishFilesWithRollback } from '../internal/node-file-publication.js';
import { resolveRasterBakePlan, type ResolvedRasterBakePlan } from '../internal/raster-bake-plan.js';
import { cacheSuccessfulPromise } from '../internal/successful-promise-cache.js';
import { fingerprint128, fingerprintDomain } from '../internal/content-digest.js';
import { compatibilityFingerprint } from '../internal/raster-identity.js';
import { parseGlb } from '../font-baker/validator.js';

export type { Compression };

export interface NodeBakeOptions<Rasters extends readonly object[] = readonly []> {
  readonly input: string | URL;
  readonly output: string | URL;
  readonly font: Omit<FontBakeDescriptor, 'formatVersion'>;
  readonly unicodeRanges?: readonly UnicodeRange[];
  /**
   * The OpenType layout features the bake keeps, as `--layout-features` tokens. Omitted, a bake keeps hb-subset's
   * default list (what shaping applies unasked, `frac numr dnom`, vertical, direction and complex-script features),
   * with or without `unicodeRanges`. `'*'`, only as the first token, starts from every feature instead; `'smcp'` or
   * `'+smcp'` adds and `'-liga'` removes. Features script shaping needs (`ccmp`, `locl`, `mark`, `mkmk`, `curs`,
   * `rlig`, the complex-script features, ...) cannot be removed. Glyphs reachable only through a dropped feature are
   * not baked, and text that enables a dropped feature throws `GlyphInputError` where it is bound to the font.
   */
  readonly layoutFeatures?: readonly string[];
  readonly rasters?: Rasters;
  /**
   * Lossless compression of the built-in rasters. `'deflate'`, the default, writes a smaller file that loads as the
   * same data. `'zstd'` writes a smaller one still: loading it fetches a small decoder, and baking it needs Node 22.15.
   * `'none'` writes them uncompressed. A third-party raster is unchanged.
   */
  readonly compression?: Compression;
  readonly signal?: AbortSignal;
}

type CheckedRasterPlans<Plans extends readonly object[]> = {
  readonly [Index in keyof Plans]: Plans[Index] extends {
    readonly baker: infer Module;
  }
    ? RasterBakePlan<Module>
    : never;
};

export interface NodeBakeExecutionReport {
  readonly timingsMs: {
    readonly read: number;
    readonly coreBake: number;
    readonly rasterBake: number;
    readonly compose: number;
    readonly validate: number;
    readonly transport: number;
    readonly write: number;
    readonly total: number;
  };
  readonly memory: {
    readonly rssBeforeBytes: number;
    readonly rssAfterBytes: number;
    /** Process-lifetime peak reported by Node, not an isolated-operation allocation claim. */
    readonly processMaxRssBytes: number;
  };
  readonly outputs: readonly {
    readonly role: BakeArtifact['role'];
    readonly file: string;
    readonly bytes: number;
    readonly fingerprint: Fingerprint;
  }[];
}

export interface NodeFontBakeReport extends FontPayloadReport {
  /** Absent when the source could not be prepared and the bake kept it as it is; `warnings` says why. */
  readonly preparation?: PreparedFontReport;
  readonly warnings?: readonly BakeWarning[];
  readonly execution: NodeBakeExecutionReport;
}

export interface NodeFontInspectOptions {
  readonly input: string | URL;
  readonly fontFaceIndex?: number;
}

export interface ProjectBakeOptions extends DiscoveryOptions {
  readonly outputRoot?: string | URL;
  /** Lossless compression of the built-in rasters of every discovered font; see {@link NodeBakeOptions}. */
  readonly compression?: Compression;
}

export interface ProjectBakeMapping {
  readonly expression: string;
  readonly sourceFile: string;
  readonly assetRoot: string;
  readonly publicPathname: string;
  readonly outputFile: string;
}

export interface ProjectBakeDiagnostic extends BakeWarning {
  readonly sourceFile: string;
  readonly expression: string;
}

export interface ProjectBakeReport {
  readonly fonts: readonly NodeFontBakeReport[];
  readonly mappings: readonly ProjectBakeMapping[];
  readonly diagnostics: readonly ProjectBakeDiagnostic[];
}

export { NodeBakeError } from '../internal/node-bake-error.js';

const defaultFontBaker = cacheSuccessfulPromise(async () => createFontBaker(await readFile(new URL(fontBakerWasmUrl))));

export async function bakeFont<const Rasters extends readonly object[]>(
  options: NodeBakeOptions<Rasters> & { readonly rasters?: Rasters & CheckedRasterPlans<Rasters> },
): Promise<NodeFontBakeReport> {
  return bakeFontWithResolvedPlans(options, normalizeCompression(options.compression));
}

export async function inspectFont(options: NodeFontInspectOptions): Promise<FontInspection> {
  const source = new Uint8Array(await readFile(filePath(options.input, 'input')));
  const fontBaker = await defaultFontBaker();
  return fontBaker.inspect({
    source,
    descriptor: fontBakeDescriptor(options.fontFaceIndex ?? 0),
  });
}

async function bakeFontWithResolvedPlans<const Rasters extends readonly object[]>(
  options: NodeBakeOptions<Rasters> & { readonly rasters?: Rasters & CheckedRasterPlans<Rasters> },
  compression: Compression,
  preparedRasters?: readonly ResolvedRasterBakePlan[],
): Promise<NodeFontBakeReport> {
  const started = performance.now();
  const rssBeforeBytes = process.memoryUsage.rss();
  const timings = {
    read: 0,
    coreBake: 0,
    rasterBake: 0,
    compose: 0,
    validate: 0,
    transport: 0,
    write: 0,
  };
  options.signal?.throwIfAborted();
  const input = filePath(options.input, 'input');
  const output = filePath(options.output, 'output');
  await assertDistinctInputOutputs(input, [output]);

  let phase = performance.now();
  const originalSource = new Uint8Array(await readFile(input));
  timings.read = performance.now() - phase;
  options.signal?.throwIfAborted();

  const fontBaker = await defaultFontBaker();
  const resolved = preparedRasters ?? (await Promise.all((options.rasters ?? []).map(resolveRasterBakePlan)));
  // A companion is named from the core font it belongs to. Only a caller that writes files knows
  // that name, and no filename carries a digest: the artifact already stamps its own identity.
  const rasters = compressRasterPlans(resolved, compression).map((plan) =>
    plan.packaging.artifact === 'external' && plan.companionName === undefined
      ? { ...plan, companionName: companionFileName(output, plan.baker.kind) }
      : plan,
  );
  const pipeline = await bakeFontPipeline({
    fontBaker,
    source: originalSource,
    fontFaceIndex: options.font.fontFaceIndex,
    ...(options.font.outlines === undefined ? {} : { outlines: options.font.outlines }),
    ...(options.unicodeRanges === undefined ? {} : { unicodeRanges: options.unicodeRanges }),
    ...(options.layoutFeatures === undefined ? {} : { layoutFeatures: options.layoutFeatures }),
    rasters,
    validateArtifact: validateFontArtifact,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  timings.coreBake = pipeline.timings.coreBake;
  timings.rasterBake = pipeline.timings.rasterBake;
  timings.compose = pipeline.timings.compose;
  timings.validate = pipeline.timings.validate;
  const { composed, preparation } = pipeline;
  const warnings = [...(pipeline.warning === undefined ? [] : [pipeline.warning]), ...composed.warnings];
  phase = performance.now();
  const report = finalizeTransport(composed.report, composed.artifacts);
  timings.transport = performance.now() - phase;

  phase = performance.now();
  const outputs = outputTargets(output, composed.artifacts);
  await publishFilesWithRollback(
    outputs.map(({ artifact, file }) => ({ bytes: artifact.bytes, file })),
    options.signal,
  );
  timings.write = performance.now() - phase;
  const rssAfterBytes = process.memoryUsage.rss();
  return {
    ...report,
    ...(preparation === undefined ? {} : { preparation }),
    ...(warnings.length === 0 ? {} : { warnings }),
    execution: {
      timingsMs: { ...timings, total: performance.now() - started },
      memory: {
        rssBeforeBytes,
        rssAfterBytes,
        processMaxRssBytes: process.resourceUsage().maxRSS * 1024,
      },
      outputs: outputs.map(({ artifact, file }) => ({
        role: artifact.role,
        file,
        bytes: artifact.bytes.byteLength,
        fingerprint: artifact.fingerprint,
      })),
    },
  };
}

export async function bakeProject(options: ProjectBakeOptions = {}): Promise<ProjectBakeReport> {
  options.signal?.throwIfAborted();
  const compression = normalizeCompression(options.compression);
  const { discoverProjectFonts } = await import('../discovery.js');
  const discovery = await discoverProjectFonts(options);
  const projectRoot = await canonicalProjectRoot(options.projectRoot);
  const outputRoot =
    options.outputRoot === undefined ? undefined : resolve(projectRoot, filePath(options.outputRoot, 'outputRoot'));
  const groups = groupDefinitions(discovery.fonts, outputRoot);
  const fonts: NodeFontBakeReport[] = [];
  for (const group of groups) {
    options.signal?.throwIfAborted();
    const plans = await loadProjectPlans(group.rasters);
    fonts.push(
      await bakeFontWithResolvedPlans(
        {
          input: group.input,
          output: group.output,
          font: { fontFaceIndex: 0 },
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
        compression,
        plans,
      ),
    );
  }
  const outputs = new Map(groups.map((group) => [group.input, group.output]));
  return {
    fonts,
    mappings: discovery.fonts.map((font) => ({
      expression: font.expression,
      sourceFile: font.sourceFile,
      assetRoot: font.assetRoot,
      publicPathname: font.publicPathname,
      outputFile: outputs.get(font.resolvedFile)!,
    })),
    diagnostics: discovery.diagnostics.map(mapDiagnostic),
  };
}

interface ProjectGroup {
  readonly input: string;
  readonly output: string;
  readonly rasters: readonly ResolvedRasterBaker[];
}

function groupDefinitions(fonts: readonly DiscoveredFontDefinition[], outputRoot: string | undefined): ProjectGroup[] {
  const groups = new Map<string, { output: string; rasters: Map<string, ResolvedRasterBaker> }>();
  const inputsByOutput = new Map<string, string>();
  for (const font of fonts) {
    const output = outputPath(font, outputRoot);
    const canonicalOutput = resolve(output);
    const existingInput = inputsByOutput.get(canonicalOutput);
    if (existingInput !== undefined && existingInput !== font.resolvedFile) {
      throw new NodeBakeError('OUTPUT_CONFLICT', 'multiple font sources resolve to one output path', output);
    }
    inputsByOutput.set(canonicalOutput, font.resolvedFile);
    const group = groups.get(font.resolvedFile) ?? { output, rasters: new Map() };
    if (group.output !== output) {
      throw new NodeBakeError('OUTPUT_CONFLICT', 'one source resolved to conflicting output paths', output);
    }
    const key = `${font.raster.specifier}\0${JSON.stringify(font.raster.options)}`;
    group.rasters.set(key, font.raster);
    groups.set(font.resolvedFile, group);
  }
  return [...groups]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([input, group]) => ({
      input,
      output: group.output,
      rasters: [...group.rasters.values()].sort((left, right) => left.specifier.localeCompare(right.specifier)),
    }));
}

async function loadRasterPlan(raster: ResolvedRasterBaker): Promise<ResolvedRasterBakePlan> {
  const namespace = await import(pathToFileURL(raster.resolvedFile).href);
  const baker = namespace.default;
  if (!isRasterBaker<typeof raster.options>(baker) || baker.kind !== raster.kind) {
    throw new NodeBakeError(
      'INVALID_RASTER_BAKER',
      `${raster.specifier} default export is not the declared ${raster.kind} ESM baker`,
      raster.resolvedFile,
    );
  }
  return resolveRasterBakePlan({
    baker,
    packaging: { artifact: 'embedded' },
    options: raster.options,
  });
}

async function loadProjectPlans(rasters: readonly ResolvedRasterBaker[]): Promise<ResolvedRasterBakePlan[]> {
  const resolved = await Promise.all(rasters.map(loadRasterPlan));
  resolved.sort(
    (left, right) =>
      left.baker.extension.localeCompare(right.baker.extension) || left.rasterKey.localeCompare(right.rasterKey),
  );
  // Each technique declares one raster; options own variants, and external packaging is explicit.
  const declared = new Set<string>();
  return resolved.map((plan) => {
    if (declared.has(plan.baker.extension)) {
      throw new NodeBakeError(
        'RASTER_EXTENSION_DUPLICATE',
        `a font may declare one ${plan.baker.kind} raster; combine the declarations into a single one whose options cover both`,
        plan.baker.extension,
      );
    }
    declared.add(plan.baker.extension);
    return {
      ...plan,
      packaging: { artifact: 'embedded' },
    };
  });
}

function isRasterBaker<Options>(value: unknown): value is RasterBakerModule<string, Options, JsonValue> {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'kind' in value &&
    typeof value.kind === 'string' &&
    'extension' in value &&
    typeof value.extension === 'string' &&
    'version' in value &&
    Number.isSafeInteger(value.version) &&
    'descriptor' in value &&
    typeof value.descriptor === 'function' &&
    'bake' in value &&
    typeof value.bake === 'function'
  );
}

function outputPath(font: DiscoveredFontDefinition, outputRoot: string | undefined): string {
  const sourceRelative = relative(font.assetRoot, font.resolvedFile);
  if (sourceRelative === '..' || sourceRelative.startsWith(`..${sep}`) || isAbsolute(sourceRelative)) {
    throw new NodeBakeError('SOURCE_OUTSIDE_ASSET_ROOT', 'resolved font escaped its asset root');
  }
  const base = outputRoot === undefined ? font.assetRoot : outputRoot;
  return join(base, bakedSiblingPath(sourceRelative));
}

/** `dir/Inter.font.glb` + `bitmap` becomes `Inter.bitmap.glb`, beside the core font. */
function companionFileName(fontOutput: string, kind: string): string {
  const name = basename(fontOutput);
  const stem = name.endsWith('.font.glb') ? name.slice(0, -'.font.glb'.length) : name.replace(/\.glb$/i, '');
  return `${stem}.${kind}.glb`;
}

function bakedSiblingPath(path: string): string {
  const extension = extname(path);
  return /\.(?:ttf|otf|woff2?)$/i.test(extension) ? `${path.slice(0, -extension.length)}.font.glb` : `${path}.font.glb`;
}

function outputTargets(
  fontOutput: string,
  artifacts: readonly BakeArtifact[],
): readonly { artifact: BakeArtifact; file: string }[] {
  const directory = dirname(fontOutput);
  const targets = artifacts.map((artifact) => {
    if (artifact.role === 'font') return { artifact, file: fontOutput };
    if (
      artifact.id === '' ||
      artifact.id === '.' ||
      artifact.id === '..' ||
      artifact.id.includes('\0') ||
      artifact.id !== artifact.id.split(/[\\/]/).at(-1)
    ) {
      throw new NodeBakeError('UNSAFE_ARTIFACT_ID', 'artifact ID must be a single filename', artifact.id);
    }
    return { artifact, file: join(directory, artifact.id) };
  });
  const files = new Set<string>();
  for (const target of targets) {
    const canonical = resolve(target.file);
    if (files.has(canonical)) {
      throw new NodeBakeError('OUTPUT_CONFLICT', 'multiple artifacts resolve to one output', canonical);
    }
    files.add(canonical);
  }
  return targets;
}

function finalizeTransport(report: FontPayloadReport, artifacts: readonly BakeArtifact[]): FontPayloadReport {
  return {
    ...report,
    transport: artifacts.flatMap(({ id, bytes }) => {
      const raw = { artifactId: id, format: 'raw', bytes: bytes.byteLength };
      return [
        raw,
        { artifactId: id, format: 'gzip', bytes: gzipSync(bytes, { level: 9 }).byteLength },
        {
          artifactId: id,
          format: 'brotli',
          bytes: brotliCompressSync(bytes, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
          }).byteLength,
        },
      ];
    }),
  };
}

function mapDiagnostic(diagnostic: DiscoveryDiagnostic): ProjectBakeDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    path: diagnostic.sourceFile,
    sourceFile: diagnostic.sourceFile,
    expression: diagnostic.expression,
  };
}

async function canonicalProjectRoot(value: string | URL | undefined): Promise<string> {
  const candidate = value === undefined ? process.cwd() : filePath(value, 'projectRoot');
  return resolve(candidate);
}

function filePath(value: string | URL, field: string): string {
  if (value instanceof URL) {
    if (value.protocol !== 'file:') {
      throw new NodeBakeError('NON_FILE_URL', `${field} must be a file URL`, value.href);
    }
    return fileURLToPath(value);
  }
  return value;
}

export interface FontFreshness {
  readonly fresh: boolean;
  readonly reason: string;
}

/** Checks source and raster fingerprints before paying the rasterization cost again. */
export async function fontIsUpToDate(request: {
  readonly output: string;
  readonly input: string;
  readonly fontFaceIndex: number;
  /** Whether the bake also keeps glyph outlines. Defaults to `false`. */
  readonly outlines?: boolean;
  readonly unicodeRanges?: readonly UnicodeRange[];
  readonly layoutFeatures?: readonly string[];
  readonly rasters: readonly {
    readonly rasterKey: string;
    readonly kind: string;
    readonly version: number;
    /** The storage a built-in raster is to declare; a file that declares another, or none, is stale. */
    readonly storage?: { readonly payloadEncoding: string; readonly compression: string } | undefined;
  }[];
  /** A split bake writes companions beside the core, so the same rasters are a different result. */
  readonly split: boolean;
}): Promise<FontFreshness> {
  let existing: Uint8Array;
  try {
    existing = await readFile(request.output);
  } catch {
    return { fresh: false, reason: 'no font at the output path' };
  }

  const source = await readFile(request.input);
  // Mirror the bake exactly. The prepared bytes carry the code points and the kept features; the dropped
  // list, which the artifact records, is compared below because two selections can prepare equal bytes.
  const prepared = prepareBakeSource(
    await defaultFontBaker(),
    source,
    request.fontFaceIndex,
    request.unicodeRanges,
    request.layoutFeatures,
  );
  const sourceFingerprint = fingerprint128(prepared.bytes, fingerprintDomain.source);

  let document: Readonly<Record<string, unknown>>;
  try {
    document = parseGlb(existing).document;
  } catch {
    return { fresh: false, reason: 'the existing font could not be parsed' };
  }
  const font = (document.extensions as Record<string, Record<string, Record<string, unknown>>> | undefined)
    ?.PMNDRS_font;
  if (font === undefined) return { fresh: false, reason: 'the existing font is not a glyph font' };
  if (font.provenance?.sourceFingerprint !== sourceFingerprint) {
    return { fresh: false, reason: 'the source font, face, unicode ranges, or layout features changed' };
  }
  if (font.provenance?.bakerVersion !== FONT_BAKER_VERSION || font.provenance.programVersion !== FONT_PROGRAM_VERSION) {
    return { fresh: false, reason: 'a different core baker produced this font' };
  }
  const recorded = (font.layoutFeatures as { readonly dropped?: unknown } | undefined)?.dropped ?? [];
  if (JSON.stringify(recorded) !== JSON.stringify(prepared.preparation?.droppedLayoutFeatures ?? [])) {
    return { fresh: false, reason: 'the font records different dropped layout features' };
  }
  if ((font.outlines !== undefined) !== (request.outlines === true)) {
    return {
      fresh: false,
      reason: request.outlines === true ? 'the font has no outlines' : 'the font carries outlines',
    };
  }

  // Raster keys describe requests; carried fingerprints also prove the written format.
  const metrics = font.metrics ?? {};
  const glyphCount = Number(metrics.glyphCount);
  const glyphIdWidth = Number(metrics.glyphIdWidth);
  const shaping = String((font.shaping ?? {}).fingerprint);
  const directory = Array.isArray(font.rasters) ? (font.rasters as Record<string, unknown>[]) : [];
  const extensions = (document.extensions ?? {}) as Record<string, Record<string, unknown> | undefined>;
  // Exact raster-set equality lets a bake remove an existing raster instead of calling it fresh.
  const present = new Set(directory.map((entry) => String(entry.rasterKey)));
  const requested = new Set(request.rasters.map((raster) => raster.rasterKey));
  if (present.size !== requested.size || [...requested].some((key) => !present.has(key))) {
    return { fresh: false, reason: `the font carries ${present.size} raster(s) and ${requested.size} were requested` };
  }

  // Packaging does not affect compatibility, but it does change which files the bake writes.
  const embedded =
    directory.length > 0 &&
    directory.every((entry) => (entry.source as { type?: string } | undefined)?.type === 'embedded');
  if (directory.length > 0 && request.split === embedded) {
    return { fresh: false, reason: request.split ? 'the font is packed, not split' : 'the font is split, not packed' };
  }

  const artifacts = [existing];
  for (const raster of request.rasters) {
    const entry = directory.find((candidate) => candidate.rasterKey === raster.rasterKey);
    if (entry === undefined) return { fresh: false, reason: `${raster.kind} is not in the font` };
    let extension = extensions[String(entry.extension)];
    if (request.split) {
      const name = companionFileName(request.output, raster.kind);
      if ((entry.source as { uri?: unknown }).uri !== name) {
        return { fresh: false, reason: `the font names another ${raster.kind} companion` };
      }
      try {
        const companion = await readFile(join(dirname(request.output), name));
        artifacts.push(companion);
        extension = (parseGlb(companion).document.extensions as typeof extensions | undefined)?.[
          String(entry.extension)
        ];
      } catch {
        return { fresh: false, reason: `the ${raster.kind} companion ${name} could not be read` };
      }
    }
    const carried = extension?.fingerprint;
    const expected = compatibilityFingerprint({
      glyphCount,
      glyphIdWidth,
      kind: raster.kind,
      rasterKey: raster.rasterKey,
      shaping,
      source: sourceFingerprint,
      version: raster.version,
    });
    if (carried !== expected) return { fresh: false, reason: `${raster.kind} was baked by a different contract` };
    if (
      raster.storage !== undefined &&
      (extension?.payloadEncoding !== raster.storage.payloadEncoding ||
        extension?.compression !== raster.storage.compression)
    ) {
      return { fresh: false, reason: `${raster.kind} is not stored with compression "${raster.storage.compression}"` };
    }
  }
  for (const artifact of artifacts) {
    if (!(await payloadsDecompress(artifact)))
      return { fresh: false, reason: 'a compressed raster cannot be decompressed' };
  }
  return { fresh: true, reason: 'every requested raster is already baked from this exact source' };
}
