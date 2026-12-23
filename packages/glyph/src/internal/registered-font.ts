import type { RegisteredFont } from '../font.js';
import type { GlyphOutlineStore } from '../glyph-outline.js';
import type { Fingerprint } from '../identity.js';
import type { JsonValue, RasterReference, RasterResourceResolver } from '../raster.js';
import type { BakedLayoutFeatureGaps } from './baked-layout-features.js';

export interface RegisteredBufferView {
  readonly byteOffset: number;
  readonly byteLength: number;
}

export interface RegisteredRasterSourceData {
  reference: RasterReference;
  extensionData?: JsonValue;
  binaryBytes?: Uint8Array;
  bufferViews?: readonly RegisteredBufferView[];
  /** Complete authenticated external or runtime-generated raster artifact. Embedded rasters use the main artifact. */
  artifactBytes?: Uint8Array<ArrayBuffer>;
  artifactFingerprint?: string;
  /** Content identities actually resolved while decoding this raster. */
  readonly resourceIdentities: Set<string>;
  readonly externalCandidates: RegisteredRasterExternalCandidate[];
  readonly resourceCandidates: RegisteredRasterResourceCandidate[];
}

export interface RegisteredRasterResourceData {
  readonly artifactFingerprint: string;
  readonly byteLength: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface RegisteredRasterExternalCandidate {
  readonly source: Extract<RasterReference['source'], { readonly type: 'external' }>;
  readonly artifactUrl?: string;
  readonly fetch?: typeof fetch;
}

export interface RegisteredRasterResourceCandidate {
  readonly artifactUrl?: string;
  readonly fetch?: typeof fetch;
  readonly resolveResource?: RasterResourceResolver;
}

export interface RegisteredFontData {
  /** Complete immutable GLB backing. Every embedded payload is a view into this allocation. */
  readonly artifactBytes: Uint8Array<ArrayBuffer>;
  /** Content identity of the complete main GLB, independent of its locator or shaping payload. */
  readonly artifactFingerprint: string;
  readonly fontFaceIndex: number;
  readonly sourceFingerprint: Fingerprint;
  sourceBytes?: Uint8Array;
  /** `sourceBytes` as the bake prepared them, rebuilt the first time a runtime raster needs them. */
  preparedSourceBytes?: Uint8Array;
  readonly sourceCandidates: RegisteredFontSourceCandidate[];
  readonly shapingProgram: Uint8Array;
  readonly glyphExtents: Uint8Array;
  readonly glyphExtentsAvailability: Uint8Array;
  /** Every glyph outline, decoded once when the font loaded; a later outlined bake of the same font adds it. */
  glyphOutlines?: GlyphOutlineStore;
  readonly rasterSources: Map<string, RegisteredRasterSourceData>;
  /** Authenticated external resources shared by every raster through canonical content identity. */
  readonly resources: Map<string, RegisteredRasterResourceData>;
  readonly unicodeVersion: string;
  /** Source layout features the bake dropped; absent for an artifact that records none, including older artifacts. */
  readonly layoutFeatures?: BakedLayoutFeatureGaps;
}

export interface RegisteredFontSourceCandidate {
  /** Fingerprint stamped for the exact source bytes available at this candidate. */
  readonly sourceFingerprint: Fingerprint;
  readonly sourceUrl: string;
  readonly fetch?: typeof fetch;
}

const dataByFont = new WeakMap<RegisteredFont, RegisteredFontData>();

export function setRegisteredFontData(font: RegisteredFont, data: RegisteredFontData): void {
  dataByFont.set(font, data);
}

export function getRegisteredFontData(font: RegisteredFont): RegisteredFontData {
  const data = dataByFont.get(font);
  if (data === undefined) throw new TypeError('font is not registered by this package');
  return data;
}

/** The dropped layout features of a registered font, or `undefined` when it records none. */
export function registeredFontLayoutFeatures(font: RegisteredFont): BakedLayoutFeatureGaps | undefined {
  return dataByFont.get(font)?.layoutFeatures;
}

export function deleteRegisteredFontData(font: RegisteredFont): void {
  dataByFont.delete(font);
}
