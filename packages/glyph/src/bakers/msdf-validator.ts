import {
  FontArtifactValidationError,
  evaluateExtensionSchema,
  parseGlb,
  validateWithKhronos,
  type KhronosValidationReport,
  type ParsedGlb,
} from '../font-baker/validator.js';
import { GlyphError } from '../glyph-error.js';
import { MSDF_RGBA8 } from '../internal/msdf-atlas.js';
import { readPayloadStorage, type DecompressRaster } from '../internal/raster-storage.js';
import { mergeBytes, unfilterRows } from '../internal/raster-unfilter.js';

import msdfSchema from './schemas/glTF.PMNDRS_font_distance_field.schema.json' with { type: 'json' };
import sourceSchema from './schemas/resourceSource.PMNDRS_font.schema.json' with { type: 'json' };
import resourceSchema from './schemas/textureResource.PMNDRS_font.schema.json' with { type: 'json' };
import type { RasterKey, Fingerprint } from '../identity.js';
import {
  RasterArtifactValidationError,
  asArray,
  asInteger,
  checkedProduct,
  claimCoreRasterViews,
  claimOtherRasterExtensionViews,
  claimRasterView,
  fail,
  isFingerprint,
  requireNonArrayObject,
  resolveRasterPageSource,
  sliceRasterView,
  stringArray,
  validateDenseRasterRecords,
  validateNativeKtx2,
  validateRasterCoverage,
  validateRasterCoverageRecords,
  validateRasterBufferViews,
  withSchemaId,
  type RasterArtifactValidationIssue,
} from '../internal/raster-artifact-validation.js';
import { canonicalJson, compatibilityFingerprint } from '../internal/raster-identity.js';
import { normalizeRasterCoverage } from '../raster-coverage.js';
import {
  MSDF_EXTENSION,
  MSDF_FILTERED_ENCODING,
  MSDF_FORMAT_VERSION,
  msdfDescriptorConfiguration,
  msdfDescriptor,
  msdfDescriptorRasterKey,
  type MsdfConfiguration,
  type MsdfDescriptor,
} from '../internal/msdf-contract.js';

const RECORD_STRIDE = 20;
const BYTES_PER_PIXEL = 4;
export type MsdfArtifactValidationIssue = RasterArtifactValidationIssue;

export interface MsdfArtifactValidationLimits {
  readonly maxTextureDimension2D: number;
  readonly maxGpuBytes: number;
}

export interface MsdfArtifactValidationContext {
  readonly rasterKey: RasterKey | string;
  readonly sourceFingerprint: Fingerprint | string;
  readonly shapingFingerprint: Fingerprint | string;
  readonly glyphCount: number;
  readonly glyphIdWidth: 16;
  readonly descriptor: MsdfDescriptor;
  readonly limits?: Partial<MsdfArtifactValidationLimits>;
}

export interface ValidatedMsdfPage {
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
  readonly source: 'embedded' | 'external';
  readonly uri?: string;
}

export interface ValidatedMsdfArtifact {
  readonly document: Readonly<Record<string, unknown>>;
  readonly rasterKey: RasterKey;
  readonly shapingFingerprint: Fingerprint;
  readonly glyphCount: number;
  readonly records: Uint8Array;
  readonly pages: readonly ValidatedMsdfPage[];
  readonly khronos: KhronosValidationReport;
}

export class MsdfArtifactValidationError extends GlyphError<'artifact-invalid'> {
  readonly issues: readonly MsdfArtifactValidationIssue[];

  constructor(issues: readonly MsdfArtifactValidationIssue[]) {
    super(
      'artifact-invalid',
      issues
        .map((issue) => `${issue.code}${issue.path === undefined ? '' : ` ${issue.path}`}: ${issue.message}`)
        .join('\n'),
    );
    this.name = 'MsdfArtifactValidationError';
    this.issues = issues;
  }
}

/** Validate one fixed MSDF companion before registering or uploading it. */
export async function validateMsdfArtifact(
  bytes: Uint8Array,
  context: MsdfArtifactValidationContext,
): Promise<ValidatedMsdfArtifact> {
  try {
    const parsed = parseGlb(bytes);
    const khronos = await validateWithKhronos(bytes, parsed.document);
    return await validateMsdfSemantics(parsed, khronos, context);
  } catch (error) {
    if (error instanceof MsdfArtifactValidationError) throw error;
    if (error instanceof FontArtifactValidationError || error instanceof RasterArtifactValidationError) {
      throw new MsdfArtifactValidationError(error.issues);
    }
    throw error;
  }
}

async function validateMsdfSemantics(
  parsed: ParsedGlb,
  khronos: KhronosValidationReport,
  context: MsdfArtifactValidationContext,
): Promise<ValidatedMsdfArtifact> {
  requireNonArrayObject(context.descriptor, '/descriptor');
  let configuration: MsdfConfiguration;
  try {
    configuration = msdfDescriptorConfiguration(context.descriptor);
  } catch {
    fail('MTSDF_DESCRIPTOR', 'descriptor is not a canonical MTSDF generation policy', '/descriptor');
  }
  const descriptorCoverage = normalizeRasterCoverage(context.descriptor.coverage);
  const canonicalDescriptor = msdfDescriptor({
    emSize: configuration.emSize,
    pixelRange: configuration.pixelRange,
    ...(descriptorCoverage === undefined ? {} : { coverage: descriptorCoverage }),
  });
  if (canonicalJson(context.descriptor) !== canonicalJson(canonicalDescriptor)) {
    fail('MTSDF_DESCRIPTOR', 'descriptor is not in canonical MTSDF form', '/descriptor');
  }
  const expectedKey = msdfDescriptorRasterKey(context.descriptor);
  if (context.rasterKey !== expectedKey) {
    fail('RASTER_KEY', 'expected raster key does not match the MTSDF descriptor', '/rasterKey');
  }
  if (!isFingerprint(context.shapingFingerprint)) {
    fail(
      'SHAPING_FINGERPRINT',
      'expected shaping fingerprint must be lowercase 128-bit hexadecimal',
      '/shapingFingerprint',
    );
  }
  if (!Number.isInteger(context.glyphCount) || context.glyphCount < 1 || context.glyphCount > 65_535) {
    fail('GLYPH_COUNT', 'expected glyph count must be in 1..=65535', '/glyphCount');
  }

  const document = parsed.document;
  const used = stringArray(document.extensionsUsed, '/extensionsUsed');
  const required = stringArray(document.extensionsRequired, '/extensionsRequired');
  const extensions = requireNonArrayObject(document.extensions, '/extensions');
  const combined = extensions.PMNDRS_font !== undefined;
  if (!used.includes(MSDF_EXTENSION) || (!combined && !required.includes(MSDF_EXTENSION))) {
    fail(
      'MTSDF_EXTENSION_REQUIRED',
      'MTSDF GLB must use its extension, and a split companion must require it',
      '/extensionsRequired',
    );
  }
  const extensionPath = `/extensions/${MSDF_EXTENSION}`;
  const extension = requireNonArrayObject(extensions[MSDF_EXTENSION], extensionPath);
  const storage = readPayloadStorage(extension, MSDF_FILTERED_ENCODING, 'MSDF');
  if ('problem' in storage) fail('PAYLOAD_STORAGE', storage.problem, extensionPath);
  const { decompress } = storage;
  const schemaIssues = evaluateExtensionSchema(
    extension,
    withSchemaId(
      msdfSchema,
      'extensions/PMNDRS_font_distance_field/schema/glTF.PMNDRS_font_distance_field.schema.json',
    ),
    extensionPath,
    [
      {
        id: 'extensions/schema/resourceSource.PMNDRS_font.schema.json',
        schema: sourceSchema,
      },
      {
        id: 'extensions/schema/textureResource.PMNDRS_font.schema.json',
        schema: resourceSchema,
      },
    ],
  );
  if (schemaIssues.length !== 0) throw new MsdfArtifactValidationError(schemaIssues);
  if (
    extension.version !== MSDF_FORMAT_VERSION ||
    extension.rasterKey !== context.rasterKey ||
    extension.fingerprint !==
      compatibilityFingerprint({
        glyphCount: context.glyphCount,
        glyphIdWidth: context.glyphIdWidth,
        kind: 'msdf',
        rasterKey: context.rasterKey,
        shaping: context.shapingFingerprint as string,
        source: context.sourceFingerprint as string,
        version: MSDF_FORMAT_VERSION,
      })
  ) {
    fail(
      'RECIPROCAL_IDENTITY',
      'MTSDF extension identity does not match the selected core font/raster binding',
      extensionPath,
    );
  }
  if (
    extension.encoding !== 'mtsdf' ||
    extension.emSize !== configuration.emSize ||
    extension.pixelRange !== configuration.pixelRange ||
    extension.planeUnitsPerEm !== configuration.planeUnitsPerEm ||
    extension.recordStride !== RECORD_STRIDE
  ) {
    fail('MTSDF_CONFIGURATION', 'artifact does not match its MTSDF descriptor', extensionPath);
  }

  const limits = resolveLimits(context.limits);
  const views = validateRasterBufferViews(parsed, 'MSDF');
  const claimedViews = new Set<number>();
  if (combined) {
    claimCoreRasterViews(extensions.PMNDRS_font, claimedViews, views.length, MSDF_EXTENSION, 'MSDF');
  }
  const coverage = validateRasterCoverage(
    parsed,
    extension,
    descriptorCoverage,
    views,
    claimedViews,
    context.glyphCount,
    extensionPath,
    'MSDF',
  );
  const recordView = asInteger(extension.recordBufferView, `${extensionPath}/recordBufferView`, 0, views.length - 1);
  claimRasterView(claimedViews, views, recordView, `${extensionPath}/recordBufferView`, 'MSDF');
  const expectedRecordBytes = checkedProduct(context.glyphCount, RECORD_STRIDE, `${extensionPath}/records`);
  if (decompress === undefined && views[recordView]?.byteLength !== expectedRecordBytes) {
    fail(
      'RECORD_LENGTH',
      'record view must contain exactly glyphCount × 20 bytes',
      `${extensionPath}/recordBufferView`,
    );
  }

  let textureArrayWidth = 0;
  let textureArrayHeight = 0;
  const pages: ValidatedMsdfPage[] = [];
  const pageValues = asArray(extension.pages, `${extensionPath}/pages`);
  for (let pageIndex = 0; pageIndex < pageValues.length; pageIndex += 1) {
    const pagePath = `${extensionPath}/pages/${pageIndex}`;
    const { source, variantPath, width, height } = msdfPage(pageValues[pageIndex], pagePath, decompress, limits);
    textureArrayWidth = Math.max(textureArrayWidth, width);
    textureArrayHeight = Math.max(textureArrayHeight, height);
    const resource = await resolveRasterPageSource(source, variantPath, parsed, views, claimedViews, 'MSDF');
    pages.push({ width, height, ...resource });
  }

  const gpuBytes = checkedProduct(
    checkedProduct(textureArrayWidth, textureArrayHeight, `${extensionPath}/pages`),
    checkedProduct(pages.length, BYTES_PER_PIXEL, `${extensionPath}/pages`),
    `${extensionPath}/pages`,
  );
  if (gpuBytes > limits.maxGpuBytes) {
    fail(
      'GPU_BUDGET',
      'MSDF padded base texture array exceeds the configured GPU byte budget',
      `${extensionPath}/pages`,
    );
  }

  for (const [index, page] of pages.entries()) {
    await validateMsdfImage(page, decompress, `${extensionPath}/pages/${index}/variants/0`);
  }
  let records = sliceRasterView(parsed, views[recordView]!);
  if (decompress !== undefined) {
    try {
      records = mergeBytes(
        await decompress(records, context.glyphCount * RECORD_STRIDE, 'MSDF records'),
        RECORD_STRIDE,
      );
    } catch (error) {
      fail('COMPRESSED_PAYLOAD', String(error), `${extensionPath}/recordBufferView`);
    }
  }
  validateDenseRasterRecords(records, pages, context.glyphCount, extensionPath, 'MSDF', true);
  validateRasterCoverageRecords(coverage, records, context.glyphCount, extensionPath, 'MSDF');
  if (combined) {
    claimOtherRasterExtensionViews(extensions, claimedViews, views.length, MSDF_EXTENSION);
  }
  if (claimedViews.size !== views.length) {
    fail('BUFFER_VIEW_UNCLAIMED', 'MSDF artifact contains an unclaimed buffer view', '/bufferViews');
  }

  return {
    document,
    rasterKey: context.rasterKey as RasterKey,
    shapingFingerprint: context.shapingFingerprint as Fingerprint,
    glyphCount: context.glyphCount,
    ...(coverage === undefined ? {} : { coverage }),
    records,
    pages,
    khronos,
  };
}

function msdfPage(
  value: unknown,
  pagePath: string,
  decompress: DecompressRaster | undefined,
  limits: MsdfArtifactValidationLimits,
) {
  const page = requireNonArrayObject(value, pagePath);
  const width = asInteger(page.width, `${pagePath}/width`, 1, limits.maxTextureDimension2D);
  const height = asInteger(page.height, `${pagePath}/height`, 1, limits.maxTextureDimension2D);
  if (page.mipLevelCount !== 1 || page.colorSpace !== 'linear') {
    fail('PAGE_BASELINE', 'MSDF pages must be single-level linear resources', pagePath);
  }
  const variants = asArray(page.variants, `${pagePath}/variants`);
  if (variants.length !== 1) {
    fail('VARIANT_COUNT', 'MSDF pages must contain exactly one variant', `${pagePath}/variants`);
  }
  const variantPath = `${pagePath}/variants/0`;
  const variant = requireNonArrayObject(variants[0], variantPath);
  if (
    variant.container !== (decompress ? undefined : 'ktx2') ||
    variant.gpuFormat !== 'rgba8unorm' ||
    variant.requiredFeature !== undefined ||
    variant.quality !== 'lossless'
  ) {
    fail('VARIANT_CONTRACT', 'MSDF pages require one lossless RGBA8 variant', variantPath);
  }
  const source = requireNonArrayObject(variant.source, `${variantPath}/source`);
  return { width, height, source, variantPath } as const;
}

async function validateMsdfImage(
  { bytes, width, height }: ValidatedMsdfPage,
  decompress: DecompressRaster | undefined,
  path: string,
): Promise<void> {
  if (decompress === undefined) return validateNativeKtx2(bytes, width, height, MSDF_RGBA8, path);
  try {
    unfilterRows(await decompress(bytes, width * height * 4, 'MSDF page'), width, height);
  } catch (error) {
    fail('COMPRESSED_PAYLOAD', String(error), path);
  }
}

function resolveLimits(limits: Partial<MsdfArtifactValidationLimits> | undefined): MsdfArtifactValidationLimits {
  const resolved = {
    maxTextureDimension2D: limits?.maxTextureDimension2D ?? 16_384,
    maxGpuBytes: limits?.maxGpuBytes ?? 256 * 1024 * 1024,
  };
  if (
    !Number.isSafeInteger(resolved.maxTextureDimension2D) ||
    resolved.maxTextureDimension2D < 1 ||
    !Number.isSafeInteger(resolved.maxGpuBytes) ||
    resolved.maxGpuBytes < 1
  ) {
    fail('VALIDATION_LIMIT', 'MSDF validation limits must be positive safe integers');
  }
  return resolved;
}
