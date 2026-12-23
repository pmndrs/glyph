#!/usr/bin/env node

import type { MsdfOptions } from '../internal/msdf-contract.js';
import type { SlugOptions } from '../internal/slug-contract.js';
import { access, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { RasterBakePlan } from '../bake.js';
import type { UnicodeRange } from '../font-baker/index.js';
import { GlyphError } from '../glyph-error.js';
import { normalizeLayoutFeatures, normalizeUnicodeRanges } from '../internal/font-selection.js';
import { assertDistinctInputOutputs, isMissing, publishFilesWithRollback } from '../internal/node-file-publication.js';
import { resolveRasterBakePlan, type ResolvedRasterBakePlan } from '../internal/raster-bake-plan.js';
import {
  bakeFont,
  bakeProject,
  fontIsUpToDate,
  inspectFont,
  NodeBakeError,
  type NodeFontBakeReport,
  type ProjectBakeOptions,
} from './bake.js';
import { formatMigrationReport, migrateProject } from './migrate.js';
import { compressionNamed, equalDecompressedArtifacts, plannedStorage, type Compression } from './raster-compress.js';

export interface CliIo {
  readonly stdout: { write(value: string): unknown };
  readonly stderr: { write(value: string): unknown };
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = { stdout: process.stdout, stderr: process.stderr },
): Promise<number> {
  const [command, ...commandArguments] = argv;
  if (command === undefined || command === '--help' || command === '-h') {
    io.stdout.write(topLevelUsage());
    return 0;
  }
  if (command === '--version' || command === '-v') {
    try {
      io.stdout.write(`@pmndrs/glyph ${await packageVersion()}\n`);
      return 0;
    } catch (error) {
      writeFailure(io, error);
      return 1;
    }
  }
  if (command === 'glyphs') return runGlyphsCommand(commandArguments, io);
  if (command === 'migrate') return runMigrateCommand(commandArguments, io);
  if (command !== 'bake') {
    io.stderr.write(`Unknown command: ${command}\n\n${topLevelUsage()}`);
    return 2;
  }

  let parsed: ParsedBakeArguments;
  try {
    parsed = parseBakeArguments(commandArguments);
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${bakeUsage()}`);
    return 2;
  }
  if (parsed.help) {
    io.stdout.write(bakeUsage());
    return 0;
  }
  try {
    const { direct } = parsed;
    if (direct !== undefined) {
      const report = await bakeDirect(direct, io).catch((error: unknown) => {
        throw outputFailure(error, direct) ?? error;
      });
      if (report === undefined) return 0;
      if (parsed.json) io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      else {
        io.stdout.write(`${direct.input} -> ${direct.output}\n`);
        io.stdout.write(`Baked 1 font in ${report.execution.timingsMs.total.toFixed(2)} ms.\n`);
      }
      for (const warning of report.warnings ?? []) io.stderr.write(`${warning.code}: ${warning.message}\n`);
      const missing = report.preparation?.missingLayoutFeatures;
      if (missing !== undefined) {
        io.stderr.write(`--layout-features the font does not have, ignored: ${missing.join(', ')}\n`);
      }
      return 0;
    }
    const report = await bakeProject(parsed.project);
    if (parsed.json) {
      io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      for (const mapping of report.mappings) {
        io.stdout.write(`${mapping.publicPathname} -> ${mapping.outputFile}\n`);
      }
      for (const diagnostic of report.diagnostics) {
        io.stderr.write(`${diagnostic.code}: ${diagnostic.message} (${diagnostic.sourceFile})\n`);
      }
      for (const font of report.fonts) {
        for (const warning of font.warnings ?? []) {
          io.stderr.write(`${warning.code}: ${warning.message} (${font.execution.outputs[0]?.file})\n`);
        }
      }
      const total = report.fonts.reduce((sum, font) => sum + font.execution.timingsMs.total, 0);
      io.stdout.write(
        `Baked ${report.fonts.length} font${report.fonts.length === 1 ? '' : 's'} in ${total.toFixed(2)} ms.\n`,
      );
    }
    return report.diagnostics.length === 0 ? 0 : 1;
  } catch (error) {
    writeFailure(io, error);
    return 1;
  }
}

function runMigrateCommand(argv: readonly string[], io: CliIo): number {
  let root: string | undefined;
  let write = false;
  let json = false;
  for (const argument of argv) {
    if (argument === '--help' || argument === '-h') {
      io.stdout.write(migrateUsage());
      return 0;
    }
    if (argument === '--write') write = true;
    else if (argument === '--json') json = true;
    else if (argument.startsWith('-') || root !== undefined) {
      io.stderr.write(`Unexpected argument: ${argument}\n\n${migrateUsage()}`);
      return 2;
    } else root = argument;
  }
  try {
    const report = migrateProject({ root: root ?? '.', write });
    io.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatMigrationReport(report));
    return 0;
  } catch (error) {
    // The one failure a caller causes is a root that is not a directory; it needs the message, not a stack.
    if (error instanceof TypeError) {
      io.stderr.write(`${error.message}\n\n${migrateUsage()}`);
      return 2;
    }
    writeFailure(io, error);
    return 1;
  }
}

interface GlyphArguments {
  readonly input: string;
  readonly fontFaceIndex: number;
  readonly names: readonly string[];
  readonly json: boolean;
  readonly unicodeSet: boolean;
  readonly help: boolean;
}

interface GlyphRecord {
  readonly unicode: string;
  readonly codePoint: number;
  readonly glyphId: number;
  readonly name?: string;
}

async function runGlyphsCommand(argv: readonly string[], io: CliIo): Promise<number> {
  let parsed: GlyphArguments;
  try {
    parsed = parseGlyphArguments(argv);
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${glyphUsage()}`);
    return 2;
  }
  if (parsed.help) {
    io.stdout.write(glyphUsage());
    return 0;
  }
  try {
    const glyphs = await inspectGlyphs(parsed);
    if (parsed.json) {
      io.stdout.write(
        `${JSON.stringify({ input: parsed.input, fontFaceIndex: parsed.fontFaceIndex, glyphs }, null, 2)}\n`,
      );
    } else if (parsed.unicodeSet) {
      io.stdout.write(`${formatUnicodeSet(glyphs.map(({ codePoint }) => codePoint))}\n`);
    } else {
      for (const glyph of glyphs) {
        io.stdout.write(`${glyph.unicode}\t${glyph.glyphId}\t${glyph.name ?? '-'}\n`);
      }
    }
    return 0;
  } catch (error) {
    writeFailure(io, error);
    return 1;
  }
}

function parseGlyphArguments(argv: readonly string[]): GlyphArguments {
  let input: string | undefined;
  let fontFaceIndex = 0;
  let fontFaceIndexSet = false;
  const names: string[] = [];
  let json = false;
  let unicodeSet = false;
  let help = false;
  const cursor = new ArgumentCursor(argv);
  for (let argument = cursor.next(); argument !== undefined; argument = cursor.next()) {
    if (argument === '--help' || argument === '-h') {
      help = true;
    } else if (argument === '--font-face-index') {
      if (fontFaceIndexSet) throw new TypeError('--font-face-index may be provided only once');
      fontFaceIndexSet = true;
      fontFaceIndex = nonnegativeInteger(cursor.value(argument), argument);
    } else if (argument === '--name') {
      names.push(cursor.value(argument));
    } else if (argument === '--json') {
      json = true;
    } else if (argument === '--unicode-set') {
      unicodeSet = true;
    } else if (argument.startsWith('-')) {
      throw new TypeError(`Unknown glyphs argument: ${argument}`);
    } else {
      input = uniqueValue(input, argument, 'font input');
    }
  }
  if (json && unicodeSet) throw new TypeError('--json and --unicode-set cannot be combined');
  if (!help && input === undefined) throw new TypeError('glyph inspection requires a font input');
  return { input: input ?? '', fontFaceIndex, names, json, unicodeSet, help };
}

async function inspectGlyphs(options: GlyphArguments): Promise<readonly GlyphRecord[]> {
  await assertReadableInput(options.input);
  let inspection;
  try {
    inspection = await inspectFont({ input: options.input, fontFaceIndex: options.fontFaceIndex });
  } catch (error) {
    if (error instanceof NodeBakeError) throw error;
    throw new NodeBakeError(
      'FONT_INSPECTION_FAILED',
      `font inspection failed: ${error instanceof Error ? error.message : String(error)}`,
      options.input,
    );
  }
  const requestedNames = new Set(options.names);
  const foundNames = new Set<string>();
  const glyphs: GlyphRecord[] = [];
  for (const glyph of inspection.glyphs) {
    const { codePoint, glyphId, name } = glyph;
    if (requestedNames.size !== 0 && (name === undefined || !requestedNames.has(name))) continue;
    if (name !== undefined) foundNames.add(name);
    glyphs.push({
      unicode: formatCodePoint(codePoint),
      codePoint,
      glyphId,
      ...(name === undefined ? {} : { name }),
    });
  }
  const missing = options.names.filter((name) => !foundNames.has(name));
  if (missing.length !== 0) {
    throw new NodeBakeError(
      'GLYPH_NAME_NOT_FOUND',
      `font has no glyph name${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`,
      options.input,
    );
  }
  return glyphs;
}

function formatUnicodeSet(codePoints: readonly number[]): string {
  if (codePoints.length === 0) return '';
  const sortedCodePoints = [...new Set(codePoints)].sort((left, right) => left - right);
  const ranges: string[] = [];
  let start = sortedCodePoints[0]!;
  let end = start;
  for (const codePoint of sortedCodePoints.slice(1)) {
    if (codePoint === end + 1) {
      end = codePoint;
      continue;
    }
    ranges.push(start === end ? formatCodePoint(start) : `${formatCodePoint(start)}-${formatCodePoint(end)}`);
    start = codePoint;
    end = codePoint;
  }
  ranges.push(start === end ? formatCodePoint(start) : `${formatCodePoint(start)}-${formatCodePoint(end)}`);
  return ranges.join(',');
}

function formatCodePoint(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

interface ParsedBakeArguments {
  readonly project: ProjectBakeOptions;
  readonly direct?: DirectBakeArguments;
  readonly json: boolean;
  readonly help: boolean;
}

interface DirectBakeArguments {
  readonly input: string;
  readonly output: string;
  readonly glyphMap?: string;
  readonly fontFaceIndex: number;
  readonly outlines: boolean;
  readonly bitmapStrikes?: readonly [number, ...number[]];
  readonly msdf: boolean;
  readonly msdfOptions?: MsdfOptions;
  readonly slug: boolean;
  readonly slugOptions?: SlugOptions;
  readonly unicodeRanges?: readonly UnicodeRange[];
  readonly layoutFeatures?: readonly string[];
  readonly check: boolean;
  readonly split: boolean;
  readonly force: boolean;
  readonly compression?: Compression;
}

/** Derives a URL-safe core name such as `My Font.ttf` -> `my-font.glb`. */
function derivedOutputPath(input: string): string {
  const base = input.split(/[\\/]/).at(-1) ?? input;
  const stem = base.replace(/\.(?:ttf|otf|ttc|otc|woff2?)$/i, '');
  const safe = stem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (safe === '') throw new TypeError(`could not derive an output name from ${input}; pass --output`);
  return `${join(dirname(input), safe)}.glb`;
}

function parseBakeArguments(argv: readonly string[]): ParsedBakeArguments {
  let projectRoot: string | undefined;
  let outputRoot: string | undefined;
  const entries: string[] = [];
  const assetRoots: string[] = [];
  let input: string | undefined;
  let output: string | undefined;
  let glyphMap: string | undefined;
  let fontFaceIndex = 0;
  let fontFaceIndexSet = false;
  let outlines = false;
  let split = false;
  let force = false;
  let compression: Compression | undefined;
  let bitmapStrikes: readonly [number, ...number[]] | undefined;
  let msdf = false;
  let msdfOptions: MsdfOptions | undefined;
  let slug = false;
  let slugOptions: SlugOptions | undefined;
  let unicodeRanges: readonly UnicodeRange[] | undefined;
  let layoutFeaturesSet = false;
  let layoutFeatures: readonly string[] | undefined;
  let check = false;
  let json = false;
  let help = false;
  const cursor = new ArgumentCursor(argv);
  for (let argument = cursor.next(); argument !== undefined; argument = cursor.next()) {
    if (argument === '--help' || argument === '-h') {
      help = true;
    } else if (argument === '--json') {
      json = true;
    } else if (argument === '--project-root') {
      projectRoot = cursor.value(argument);
    } else if (argument === '--output-root') {
      outputRoot = cursor.value(argument);
    } else if (argument === '--entry') {
      entries.push(cursor.value(argument));
    } else if (argument === '--asset-root') {
      assetRoots.push(cursor.value(argument));
    } else if (argument === '--input') {
      input = uniqueValue(input, cursor.value(argument), argument);
    } else if (argument === '--output') {
      output = uniqueValue(output, cursor.value(argument), argument);
    } else if (argument === '--glyph-map') {
      glyphMap = uniqueValue(glyphMap, cursor.value(argument), argument);
    } else if (argument === '--font-face-index') {
      if (fontFaceIndexSet) throw new TypeError('--font-face-index may be provided only once');
      fontFaceIndexSet = true;
      fontFaceIndex = nonnegativeInteger(cursor.value(argument), argument);
    } else if (argument === '--outlines') {
      if (outlines) throw new TypeError('--outlines may be provided only once');
      outlines = true;
    } else if (argument === '--bitmap') {
      if (bitmapStrikes !== undefined) throw new TypeError('--bitmap may be provided only once');
      bitmapStrikes = bitmapStrikeList(cursor.value(argument));
    } else if (argument === '--msdf') {
      if (msdf) throw new TypeError('--msdf may be provided only once');
      msdf = true;
      // A bare --msdf keeps meaning "the defaults".
      const settings = cursor.optionalValue();
      if (settings !== undefined) msdfOptions = parseMsdfOptions(settings);
    } else if (argument === '--slug') {
      if (slug) throw new TypeError('--slug may be provided only once');
      slug = true;
      const settings = cursor.optionalValue();
      if (settings !== undefined) slugOptions = parseSlugOptions(settings);
    } else if (argument === '--unicodes') {
      if (unicodeRanges !== undefined) throw new TypeError('--unicodes may be provided only once');
      unicodeRanges = parseUnicodeSet(cursor.value(argument));
    } else if (argument === '--layout-features') {
      if (layoutFeaturesSet) throw new TypeError('--layout-features may be provided only once');
      layoutFeaturesSet = true;
      // A removal token such as `-liga` starts with a dash; only another `--` option ends a separate value.
      layoutFeatures = parseLayoutFeatures(cursor.value(argument, 'single-dash'));
    } else if (argument === '--check') {
      check = true;
    } else if (argument === '--split') {
      split = true;
    } else if (argument === '--force') {
      force = true;
    } else if (argument === '--compression') {
      const name = cursor.optionalValue();
      if (compression !== undefined || (compression = compressionNamed(name)) === undefined) {
        throw new TypeError('--compression takes "deflate" (the default), "zstd" or "none" (uncompressed), once');
      }
    } else {
      throw new TypeError(`Unknown argument: ${argument}`);
    }
  }
  const directSelected =
    input !== undefined ||
    output !== undefined ||
    glyphMap !== undefined ||
    outlines ||
    bitmapStrikes !== undefined ||
    msdf ||
    slug ||
    unicodeRanges !== undefined ||
    layoutFeaturesSet ||
    check ||
    split ||
    force ||
    fontFaceIndexSet;
  const projectSelected =
    projectRoot !== undefined || outputRoot !== undefined || entries.length !== 0 || assetRoots.length !== 0;
  if (directSelected && projectSelected)
    throw new TypeError('direct font options cannot be mixed with project discovery');
  if (directSelected && input === undefined) {
    throw new TypeError('direct font baking requires --input');
  }
  return {
    project: {
      ...(projectRoot === undefined ? {} : { projectRoot }),
      ...(outputRoot === undefined ? {} : { outputRoot }),
      ...(entries.length === 0 ? {} : { entries }),
      ...(assetRoots.length === 0 ? {} : { assetRoots }),
      ...(compression === undefined ? {} : { compression }),
    },
    ...(directSelected
      ? {
          direct: {
            input: input!,
            output: output ?? derivedOutputPath(input!),
            ...(glyphMap === undefined ? {} : { glyphMap }),
            fontFaceIndex,
            outlines,
            ...(bitmapStrikes === undefined ? {} : { bitmapStrikes }),
            msdf,
            ...(msdfOptions === undefined ? {} : { msdfOptions }),
            slug,
            ...(slugOptions === undefined ? {} : { slugOptions }),
            ...(unicodeRanges === undefined ? {} : { unicodeRanges }),
            ...(layoutFeatures === undefined ? {} : { layoutFeatures }),
            check,
            split,
            force,
            ...(compression === undefined ? {} : { compression }),
          },
        }
      : {}),
    json,
    help,
  };
}

function uniqueValue(previous: string | undefined, value: string, option: string): string {
  if (previous !== undefined) throw new TypeError(`${option} may be provided only once`);
  return value;
}

function nonnegativeInteger(value: string, option: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new TypeError(`${option} requires a nonnegative integer`);
  return parsed;
}

function bitmapStrikeList(value: string): readonly [number, ...number[]] {
  const strikes = value.split(',').map((part) => Number(part));
  if (strikes.length === 0 || strikes.some((strike) => !Number.isSafeInteger(strike) || strike <= 0)) {
    throw new TypeError('--bitmap requires a comma-separated list of positive integer ppem strikes');
  }
  return strikes as [number, ...number[]];
}

function parseUnicodeSet(value: string): readonly UnicodeRange[] {
  const ranges = value.split(',').map((part) => {
    const match = /^U\+([0-9A-Fa-f]{1,6})(?:-U\+?([0-9A-Fa-f]{1,6})|-([0-9A-Fa-f]{1,6}))?$/u.exec(part.trim());
    if (match === null) throw new TypeError('--unicodes requires comma-separated U+XXXX or U+XXXX-YYYY ranges');
    const start = Number.parseInt(match[1]!, 16);
    const end = Number.parseInt(match[2] ?? match[3] ?? match[1]!, 16);
    if (start > end || end > 0x10ffff) {
      throw new TypeError('--unicodes ranges must be ordered Unicode scalar values at or below U+10FFFF');
    }
    return { start, end };
  });
  return normalizeUnicodeRanges(ranges);
}

function parseLayoutFeatures(value: string): readonly string[] {
  return normalizeLayoutFeatures(value.split(','), '--layout-features');
}

async function bakeDirect(
  options: DirectBakeArguments,
  io: { readonly stdout: { write(text: string): unknown } },
): Promise<NodeFontBakeReport | undefined> {
  await assertReadableInput(options.input);
  const compression = options.compression ?? 'deflate';
  const { plans, resolved } = await directRasterPlans(options);
  if (options.check) {
    // Nothing to compare against is a stale result, and a bake could not change that.
    await assertCheckedFile(options.output, 'STALE_OUTPUT', 'no font exists at the requested output');
    if (options.glyphMap !== undefined) {
      await assertCheckedFile(options.glyphMap, 'STALE_GLYPH_MAP', 'no glyph map exists at the requested path');
    }
  }
  if (!options.check && !options.force) {
    const freshness = await fontIsUpToDate({
      output: options.output,
      input: options.input,
      fontFaceIndex: options.fontFaceIndex,
      outlines: options.outlines,
      ...(options.unicodeRanges === undefined ? {} : { unicodeRanges: options.unicodeRanges }),
      ...(options.layoutFeatures === undefined ? {} : { layoutFeatures: options.layoutFeatures }),
      rasters: resolved.map((plan) => ({
        rasterKey: plan.rasterKey,
        kind: plan.baker.kind,
        version: plan.baker.version,
        storage: plannedStorage(plan, compression),
      })),
      split: options.split,
    });
    if (freshness.fresh) {
      io.stdout.write(`${options.output} is up to date — ${freshness.reason}\n`);
      return undefined;
    }
  }
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'text-bake-'));
  try {
    const staged = options.check || options.glyphMap !== undefined;
    // The core font names its companions after itself, so a staged bake keeps the published name.
    const output = staged ? join(temporaryDirectory, basename(options.output)) : options.output;
    const publishedFile = (file: string): string =>
      file === output ? options.output : join(dirname(options.output), basename(file));
    let glyphMapBytes: Uint8Array | undefined;
    if (options.glyphMap !== undefined) {
      await assertDistinctInputOutputs(options.input, [options.output, options.glyphMap]);
      glyphMapBytes = await createGlyphMap(options);
    }
    const report = await bakeFont({
      input: options.input,
      output,
      font: { fontFaceIndex: options.fontFaceIndex, outlines: options.outlines },
      ...(options.unicodeRanges === undefined ? {} : { unicodeRanges: options.unicodeRanges }),
      ...(options.layoutFeatures === undefined ? {} : { layoutFeatures: options.layoutFeatures }),
      rasters: plans,
      compression,
    });
    if (options.check) {
      for (const { file } of report.execution.outputs) {
        const published = publishedFile(file);
        await assertCheckedFile(published, 'STALE_OUTPUT', 'no font exists at the requested output');
        const [expected, actual] = await Promise.all([readFile(published), readFile(file)]);
        // Compressors differ between Node builds, so compressed payloads are compared by what they decompress to.
        if (
          !expected.equals(actual) &&
          !(compression !== 'none' && (await equalDecompressedArtifacts(expected, actual)))
        ) {
          throw new NodeBakeError(
            'STALE_OUTPUT',
            'baked font is not byte-identical to the requested output',
            published,
          );
        }
      }
      if (options.glyphMap !== undefined && glyphMapBytes !== undefined) {
        const expectedGlyphMap = await readFile(options.glyphMap);
        if (!expectedGlyphMap.equals(glyphMapBytes)) {
          throw new NodeBakeError(
            'STALE_GLYPH_MAP',
            'generated glyph map is not byte-identical to the requested output',
            options.glyphMap,
          );
        }
      }
    } else if (options.glyphMap !== undefined && glyphMapBytes !== undefined) {
      const fonts = await Promise.all(
        report.execution.outputs.map(async ({ file }) => ({ bytes: await readFile(file), file: publishedFile(file) })),
      );
      await assertDistinctInputOutputs(options.input, [...fonts.map(({ file }) => file), options.glyphMap]);
      const started = performance.now();
      await publishFilesWithRollback([...fonts, { bytes: glyphMapBytes, file: options.glyphMap }]);
      return reportWithPublishedOutput(report, publishedFile, performance.now() - started);
    }
    return staged ? reportWithPublishedOutput(report, publishedFile, 0) : report;
  } finally {
    await rm(temporaryDirectory, { force: true, recursive: true });
  }
}

/**
 * Opens the font named by `--input` before any bake work, so a missing, unreadable or directory path is reported as
 * the caller's mistake on one line instead of surfacing as a file-system stack from deep inside the bake.
 */
async function assertReadableInput(input: string): Promise<void> {
  let handle;
  try {
    handle = await open(input, 'r');
  } catch (error) {
    const problem = fileSystemProblem(error);
    if (problem === undefined) throw error;
    throw new NodeBakeError('INPUT_UNREADABLE', `cannot read the font input: ${problem}`, input, { cause: error });
  }
  try {
    if (!(await handle.stat()).isFile()) {
      throw new NodeBakeError('INPUT_UNREADABLE', 'cannot read the font input: it is not a file', input);
    }
  } finally {
    await handle.close();
  }
}

/**
 * Reports a file-system failure writing a caller-named output (or creating its directory or its temporary sibling) as
 * `OUTPUT_UNWRITABLE` on that output. Any other failure, including one at a path the caller did not name, is returned
 * as `undefined` and keeps its stack.
 */
function outputFailure(error: unknown, options: DirectBakeArguments): NodeBakeError | undefined {
  const problem = fileSystemProblem(error);
  const failedPath = (error as { readonly path?: unknown }).path;
  if (problem === undefined || typeof failedPath !== 'string') return undefined;
  const failed = resolve(failedPath);
  if (failed === resolve(options.input)) return undefined;
  for (const output of [options.output, options.glyphMap]) {
    if (output === undefined) continue;
    const directory = dirname(resolve(output));
    // The output itself, a temporary or backup file beside it, or a directory on the way to it (named, as the
    // others are not worth naming).
    const beside = dirname(failed) === directory;
    if (beside || directory === failed || directory.startsWith(`${failed}${sep}`)) {
      const at = beside ? '' : ` at ${failedPath}`;
      return new NodeBakeError('OUTPUT_UNWRITABLE', `cannot write the output: ${problem}${at}`, output, {
        cause: error,
      });
    }
  }
  return undefined;
}

/** Describes the file-system error codes a caller's path can cause; anything else is not the caller's to fix. */
function fileSystemProblem(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined;
  switch (error.code) {
    case 'ENOENT':
      return 'no such file or directory';
    case 'ENOTDIR':
      return 'a parent path is not a directory';
    case 'EISDIR':
      return 'it is a directory';
    case 'EACCES':
    case 'EPERM':
      return 'permission denied';
    case 'EROFS':
      return 'read-only file system';
    case 'ENOSPC':
      return 'no space left on device';
    default:
      return undefined;
  }
}

async function assertCheckedFile(
  path: string,
  reason: 'STALE_OUTPUT' | 'STALE_GLYPH_MAP',
  message: string,
): Promise<void> {
  try {
    await access(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
    throw new NodeBakeError(reason, `${message}; run without --check to create it`, path);
  }
}

async function createGlyphMap(options: DirectBakeArguments): Promise<Uint8Array> {
  const inspection = await inspectFont({ input: options.input, fontFaceIndex: options.fontFaceIndex });
  const names = new Map<string, number>();
  for (const { codePoint, name } of inspection.glyphs) {
    if (name === undefined || name.length === 0 || !selectedCodePoint(codePoint, options.unicodeRanges)) continue;
    const previous = names.get(name);
    if (previous !== undefined && previous !== codePoint) {
      throw new NodeBakeError(
        'AMBIGUOUS_GLYPH_NAME',
        `${name} maps to both ${formatCodePoint(previous)} and ${formatCodePoint(codePoint)} in the selected Unicode set`,
        options.input,
      );
    }
    names.set(name, codePoint);
  }
  return new TextEncoder().encode(
    `${JSON.stringify(Object.fromEntries([...names].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))), null, 2)}\n`,
  );
}

function selectedCodePoint(codePoint: number, ranges: readonly UnicodeRange[] | undefined): boolean {
  return ranges === undefined || ranges.some(({ start, end }) => codePoint >= start && codePoint <= end);
}

function reportWithPublishedOutput(
  report: NodeFontBakeReport,
  publishedFile: (stagedFile: string) => string,
  publishDuration: number,
): NodeFontBakeReport {
  return {
    ...report,
    execution: {
      ...report.execution,
      timingsMs: {
        ...report.execution.timingsMs,
        write: report.execution.timingsMs.write + publishDuration,
        total: report.execution.timingsMs.total + publishDuration,
      },
      outputs: report.execution.outputs.map((output) => ({ ...output, file: publishedFile(output.file) })),
    },
  };
}

type DirectRasterBakePlan =
  | RasterBakePlan<typeof import('../bakers/bitmap.js').bitmapBaker>
  | RasterBakePlan<typeof import('../bakers/msdf.js').msdfBaker>
  | RasterBakePlan<typeof import('../bakers/slug.js').slugBaker>;

interface DirectRasterPlans {
  readonly plans: DirectRasterBakePlan[];
  readonly resolved: readonly ResolvedRasterBakePlan[];
}

/** Resolves each plan while its concrete baker type still witnesses the associated options. */
async function directRasterPlans(options: DirectBakeArguments): Promise<DirectRasterPlans> {
  const packaging = { artifact: options.split ? 'external' : 'embedded' } as const;
  const plans: DirectRasterBakePlan[] = [];
  const resolutions: Promise<ResolvedRasterBakePlan>[] = [];
  // Naming no format is not a request for a font that cannot render; it is not having chosen.
  if (options.bitmapStrikes === undefined && !options.msdf && !options.slug) {
    const { msdfBaker } = await import('../bakers/msdf.js');
    const plan = { baker: msdfBaker, packaging, options: undefined };
    plans.push(plan);
    resolutions.push(resolveRasterBakePlan(plan));
    return { plans, resolved: await Promise.all(resolutions) };
  }
  if (options.bitmapStrikes !== undefined) {
    const { bitmapBaker } = await import('../bakers/bitmap.js');
    const plan = { baker: bitmapBaker, packaging, options: { strikes: options.bitmapStrikes } };
    plans.push(plan);
    resolutions.push(resolveRasterBakePlan(plan));
  }
  if (options.msdf) {
    const { msdfBaker } = await import('../bakers/msdf.js');
    const plan = { baker: msdfBaker, packaging, options: options.msdfOptions };
    plans.push(plan);
    resolutions.push(resolveRasterBakePlan(plan));
  }
  if (options.slug) {
    const { slugBaker } = await import('../bakers/slug.js');
    const plan = { baker: slugBaker, packaging, options: options.slugOptions };
    plans.push(plan);
    resolutions.push(resolveRasterBakePlan(plan));
  }
  return { plans, resolved: await Promise.all(resolutions) };
}

/** Parses `em-size=32,pixel-range=6` — technique-specific settings. Atlas cost scales with the square of em size, so small-size faces can override the size-64 default. */
function parseMsdfOptions(value: string): MsdfOptions {
  const options: { emSize?: number; pixelRange?: number } = {};
  for (const entry of value.split(',')) {
    const separator = entry.indexOf('=');
    if (separator < 1) {
      throw new TypeError(`--msdf settings must be key=value pairs: ${entry}`);
    }
    const key = entry.slice(0, separator).trim();
    const raw = entry.slice(separator + 1).trim();
    if (key === 'em-size') options.emSize = positiveInteger(raw, 'em-size');
    else if (key === 'pixel-range') options.pixelRange = positiveInteger(raw, 'pixel-range');
    else throw new TypeError(`Unknown --msdf setting: ${key}`);
  }
  return options;
}

function parseSlugOptions(value: string): SlugOptions {
  const options: { cubicSubdivisions?: number } = {};
  for (const entry of value.split(',')) {
    const separator = entry.indexOf('=');
    if (separator < 1) {
      throw new TypeError(`--slug settings must be key=value pairs: ${entry}`);
    }
    const key = entry.slice(0, separator).trim();
    const raw = entry.slice(separator + 1).trim();
    if (key === 'cubic-subdivisions') {
      options.cubicSubdivisions = boundedInteger(raw, 'cubic-subdivisions', '--slug', 1, 16);
    } else throw new TypeError(`Unknown --slug setting: ${key}`);
  }
  return options;
}

function boundedInteger(value: string, label: string, flag: string, low: number, high: number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < low || parsed > high) {
    throw new TypeError(`${flag} ${label} must be an integer from ${low} to ${high}: ${value}`);
  }
  return parsed;
}

function positiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new TypeError(`--msdf ${label} must be a positive integer: ${value}`);
  }
  return parsed;
}

/**
 * Walks one command's arguments. Every option that takes a value accepts it as the next argument (`--input font.ttf`)
 * or after `=` in the same argument (`--input=font.ttf`). An inline value is taken verbatim, so it may begin with a
 * dash; a separate value must not look like the next option. A flag given an inline value is rejected.
 */
class ArgumentCursor {
  readonly #argv: readonly string[];
  #index = -1;
  #option: string | undefined;
  #inline: string | undefined;

  constructor(argv: readonly string[]) {
    this.#argv = argv;
  }

  /** Moves to the next argument and returns it, without any inline `=value`; `undefined` once all are read. */
  next(): string | undefined {
    if (this.#inline !== undefined) throw new TypeError(`${this.#option} does not take a value`);
    this.#index += 1;
    const argument = this.#argv[this.#index];
    const separator = argument?.startsWith('--') === true ? argument.indexOf('=') : -1;
    this.#option = separator < 0 ? argument : argument!.slice(0, separator);
    this.#inline = separator < 0 ? undefined : argument!.slice(separator + 1);
    return this.#option;
  }

  /**
   * The current option's required value. A separate value starting with `-` is the next option, unless `dashes` is
   * `'single-dash'`, for values such as `-liga` where only a `--` argument is.
   */
  value(option: string, dashes: 'none' | 'single-dash' = 'none'): string {
    const inline = this.#takeInline();
    if (inline !== undefined) {
      if (inline === '') throw new TypeError(`${option} requires a value`);
      return inline;
    }
    const value = this.#argv[this.#index + 1];
    if (value === undefined || value.startsWith(dashes === 'none' ? '-' : '--')) {
      throw new TypeError(`${option} requires a value`);
    }
    this.#index += 1;
    return value;
  }

  /** The current option's optional value: inline, or a following argument that does not start with `-`. */
  optionalValue(): string | undefined {
    const inline = this.#takeInline();
    if (inline !== undefined) return inline;
    const value = this.#argv[this.#index + 1];
    if (value === undefined || value.startsWith('-')) return undefined;
    this.#index += 1;
    return value;
  }

  #takeInline(): string | undefined {
    const inline = this.#inline;
    this.#inline = undefined;
    return inline;
  }
}

async function packageVersion(): Promise<string> {
  const value: unknown = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('version' in value)) {
    throw new TypeError('@pmndrs/glyph package metadata has no version');
  }
  const version = value.version;
  if (typeof version !== 'string' || version.length === 0) {
    throw new TypeError('@pmndrs/glyph package metadata has an invalid version');
  }
  return version;
}

function writeFailure(io: CliIo, error: unknown): void {
  const failure = bakeFailure(error);
  if (failure !== undefined) {
    io.stderr.write(`${failure.reason}: ${failure.message}${failure.path === undefined ? '' : ` (${failure.path})`}\n`);
  } else {
    io.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  }
}

/**
 * Every bake error class (`NodeBakeError`, the portable `FontBakeError`, the raster bakers' errors) is a `bake-failed`
 * `GlyphError` carrying a `reason` code and, when one applies, a `path`. Those print as one `REASON: message (path)`
 * line; anything else is unexpected and keeps its stack.
 */
function bakeFailure(error: unknown): { reason: string; message: string; path: string | undefined } | undefined {
  if (!(error instanceof GlyphError) || error.code !== 'bake-failed') return undefined;
  const { reason, path } = error as { readonly reason?: unknown; readonly path?: unknown };
  if (typeof reason !== 'string') return undefined;
  return { reason, message: error.message, path: typeof path === 'string' ? path : undefined };
}

function topLevelUsage(): string {
  return `Usage: glyph <command> [options]

Portable font baking for @pmndrs/glyph.

Commands:
  bake                  Bake font shaping data and optional raster formats
  glyphs <font>         List Unicode mappings and font-provided glyph names
  migrate [directory]   Move a project from @pmndrs/glyph 0.1 to 0.2

Global options:
  -h, --help            Show this help
  -v, --version         Show the installed @pmndrs/glyph version

Run "glyph <command> --help" for command-specific options and examples.
`;
}

function glyphUsage(): string {
  return `Usage: glyph glyphs <font> [options]

List the font's Unicode mappings and surface glyph names retained in its post or
CFF data. Fonts without authored names still report exact glyph IDs.

Options:
  --font-face-index <n>  Collection face to inspect (default: 0)
  --name <glyph-name>    Select an exact font-provided glyph name; repeatable
  --json                 Emit structured Unicode, glyph ID, and name records
  --unicode-set          Emit a compressed set for glyph bake --unicodes
  -h, --help             Show this help

An option's value may follow it as the next argument or after "=": --name=globe.

Examples:
  glyph glyphs fa-solid-900.ttf --name globe --json
  glyph glyphs fa-solid-900.ttf --name globe --name earth-americas --unicode-set
`;
}

function migrateUsage(): string {
  return `Usage: glyph migrate [directory] [options]

Move a project from @pmndrs/glyph 0.1 to 0.2. Install 0.2 first, then run this in the
project. It reads JavaScript, TypeScript, JSX, Vue files and package.json scripts under
the directory (default: the current one). It skips dot-directories and directories
named node_modules, dist, build, out or coverage. Without --write it changes nothing.
With --write it scans every file first, then writes; read the diff before you commit.
It exits 0 when the scan completes, whatever it finds.

Each finding is one of:
  fix      A rename or deletion with no decision in it. --write applies it. A rename
           is a fix only in a file that imports the package or builds on one that does.
  review   A removed or changed API whose replacement depends on the application.
           The finding names the file, line, what to do and the guide section.
           A file that is not UTF-8 or does not parse is a review and is never written.

Options:
  --write   Apply every fix
  --json    Print the report as JSON: findings (rule, kind, file, line, column, found,
            replacement, instruction, guide), a checklist, and guidePath, the absolute
            path of MIGRATION-0.2.md in the installed package
  -h, --help

With a coding agent: run "glyph migrate --write", then give it "glyph migrate --json"
and the guide at guidePath, and have it resolve each review finding, run the project's
typecheck and tests, and run "glyph migrate" again until no fix remains.

Examples:
  npx glyph migrate
  npx glyph migrate --write
  npx glyph migrate src --json
`;
}

function bakeUsage(): string {
  return `Usage:
  glyph bake [discovery options]
  glyph bake --input <font> [--output <font.glb>] [options]

Bake one known font directly, or discover glyph.fontFace() declarations in a project.
Direct options and discovery options cannot be mixed. With no bake options, discovery
scans the current project and writes beside each source asset. An option's value may
follow it as the next argument or after "=": --layout-features=-liga.

Direct font options:
  --input <path>         Source TTF, OTF, TTC, or OTC font
  --output <path>        Output GLB (default: the input name, beside it, url-safe)
                        Example: "My Font.ttf" bakes to my-font.glb
  --glyph-map <path>     Write name-to-code-point JSON for the selected Unicode set
  --font-face-index <n>  Collection face to bake (default: 0)
  --unicodes <set>       Unicode set used to prepare a smaller source font
                        Example: U+0020-007E,U+00A0-00FF,U+4E00-9FFF
                        Selects code points, not raw glyph IDs
  --layout-features <tokens>
                        OpenType features to keep, comma-separated, with or without --unicodes
                        Default: the common set (liga, kern, calt, frac, ccmp, locl, mark,
                        vertical and complex-script features, ...); discretionary features such
                        as smcp, onum, tnum, zero, ssXX and cvXX are dropped
                        smcp or +smcp adds, -liga removes, * (first only) starts from every feature
                        Examples: smcp,onum  *  *,-ss01,-ss02  -liga
                        Features script shaping needs (ccmp, locl, rvrn, mark, mkmk, curs, rlig,
                        rclt, complex-script features) cannot be removed. Text that enables a
                        dropped feature throws where it is bound to the font
  --outlines             Also keep every glyph's outline, read with outlineAt() on glyphs() or readGlyphs()

Raster options:
  --bitmap <ppem,...>    Embed Bitmap at positive integer ppem strikes (example: 16,32)
  --msdf [settings]      Embed the MSDF raster, optionally configured
                        Settings: em-size (default 64), pixel-range (default 8)
                        Example: --msdf em-size=32,pixel-range=6
  --slug [settings]      Embed the Slug raster, optionally configured
                        Settings: cubic-subdivisions (default 4, CFF sources only)
                        Example: --slug cubic-subdivisions=8
                        With none selected, MSDF is baked

Packaging options:
  --split                Write each raster beside the core as <name>.<technique>.glb
                        Default packs every raster into the one output file
  --force                Always bake, skipping the up-to-date check

Compression (direct and discovery):
  --compression=<deflate|zstd|none>
                        Lossless compression of the built-in rasters (default: deflate)
                        zstd is smaller; loading it fetches a small decoder, and baking it needs Node 22.15
                        none writes uncompressed KTX2 data
                        Example: --compression=none or --compression none
                        Glyph versions before 0.2 cannot read a compressed font

Discovery options:
  --project-root <path>  Project root (default: current directory)
  --entry <path>         Restrict discovery to an entry; repeatable
  --asset-root <path>    Local asset root; repeatable (default: public)
  --output-root <path>   Mirror asset-relative outputs under this directory

Output options:
  --check                Rebuild in temporary storage and require byte-identical output
                        (compressed data may differ in bytes if it decompresses to the same data)
  --json                 Print the complete machine-readable bake report
  -h, --help             Show this help

Examples:
  glyph bake --input Inter-Regular.ttf --output inter.font.glb --bitmap 16,32 --msdf --slug
  glyph bake --input Inter-Regular.ttf --output inter-latin.font.glb --unicodes U+0020-007E --msdf
  glyph bake --input Inter-Regular.ttf --output inter-latin.font.glb --unicodes U+0020-007E --layout-features tnum,zero --msdf
  glyph bake --input fa-solid-900.ttf --output icons.font.glb --unicodes U+F000-F8FF --glyph-map icons.json --msdf
  glyph bake --input Inter-Regular.ttf --output inter-small.font.glb --msdf em-size=32
  glyph bake --project-root . --output-root public/generated
  glyph bake --input Inter-Regular.ttf --output inter.font.glb --msdf --check
  glyph bake --input Inter-Regular.ttf --output inter.font.glb --bitmap 16,32 --msdf --slug --compression=none

`;
}

const invoked = process.argv[1];
if (invoked !== undefined && import.meta.url === pathToFileURL(resolve(invoked)).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
