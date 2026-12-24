import * as THREE from 'three/webgpu';

import type { PortableResourceGroupPayload } from '../../config/resources.js';
import { slugSchema } from '../../raster/slug.js';
import { SLUG_RESIDENT_BAND_CURVE_WIDTH, SlugBandResidency } from '../../raster/internal/slug-residency.js';
import { UnreadRecords, drawnRecords, type RetainedBuffer } from './host-buffer.js';
import { bufferMember, dataTexture, ownedUint32, textureMember } from './portable-resource.js';
import type { RetainedSlugPage } from './renderer-resources.js';
import { slugGlyphTable } from './slug-glyph-table.js';

/**
 * Realizes one Slug page whose band curves start empty. The header grid is uploaded whole; a glyph's band entries are
 * resolved into the band-curve texture, and its table row pointed at them, the first time a publication commits an
 * instance of it (see `syncSlugDraws`), before the frame that draws it.
 */
export function createSlugPage(data: PortableResourceGroupPayload): RetainedSlugPage {
  const headers = textureMember(data, 'headers', 'r32uint', 'Slug');
  const headerBytes = ownedUint32(headers.bytes);
  const headerTexture = dataTexture(
    headerBytes,
    headers.width,
    headers.height,
    THREE.RedIntegerFormat,
    THREE.UnsignedIntType,
  );
  const residency = new SlugBandResidency(
    bufferMember(data, 'curves', 'Slug').bytes,
    bufferMember(data, 'references', 'Slug').bytes,
    bufferMember(data, 'glyphs', 'Slug').bytes,
  );
  const bandCurveTexture = dataTexture(
    residency.entries,
    SLUG_RESIDENT_BAND_CURVE_WIDTH,
    residency.lines,
    THREE.RGBAIntegerFormat,
    THREE.UnsignedIntType,
  );
  const glyphTable = slugGlyphTable(residency.table);
  return {
    headerTexture,
    headerWidth: headers.width,
    bandCurveTexture,
    bandCurveWidth: SLUG_RESIDENT_BAND_CURVE_WIDTH,
    glyphTable,
    get byteLength() {
      return headerBytes.byteLength + residency.entries.byteLength + glyphTable.byteLength;
    },
    use(lane, start, end, stride) {
      const admission = residency.use(lane, start, end, stride);
      if (admission === undefined) return;
      if (admission.grew) {
        // A texture cannot change size in place: release the GPU copy and let the next frame rebuild it.
        bandCurveTexture.dispose();
        bandCurveTexture.image = {
          data: residency.entries,
          width: SLUG_RESIDENT_BAND_CURVE_WIDTH,
          height: residency.lines,
        };
      }
      bandCurveTexture.needsUpdate = true;
      for (const row of admission.rows) glyphTable.write(residency.table, row);
    },
    dispose() {
      headerTexture.dispose();
      bandCurveTexture.dispose();
      glyphTable.texture.dispose();
    },
  };
}

const pageByMaterial = new WeakMap<THREE.Material, RetainedSlugPage>();

/** Records which page every draw of `material` reads. */
export function registerSlugPageUse(material: THREE.NodeMaterial, page: RetainedSlugPage): void {
  pageByMaterial.set(material, page);
}

/** What the publication pass reads for one Slug draw; the lane belongs to the draw, which is rebuilt with its buffers. */
interface SlugDrawState {
  readonly page: RetainedSlugPage;
  /** `[glyph table row, placement slot]` per instance. */
  readonly glyphs: UnreadRecords;
}

/** Remembers a new Slug draw's page and glyph lane. */
export function attachSlugDrawState(
  mesh: THREE.Mesh,
  material: THREE.Material,
  lanes: ReadonlyMap<RetainedBuffer['codecBufferId'], RetainedBuffer>,
): void {
  const page = pageByMaterial.get(material);
  const glyphs = lanes.get(slugSchema.buffers.glyph.id);
  if (page === undefined || glyphs === undefined) return;
  const state: SlugDrawState = { page, glyphs: new UnreadRecords(glyphs) };
  mesh.userData.pmndrsGlyphSlug = state;
}

/**
 * Makes resident the glyphs a publication wrote into every Slug draw, before the frame that first shows them. A draw
 * reads only the records it has not read yet.
 */
export function syncSlugDraws(draws: readonly THREE.Mesh[]): void {
  for (const mesh of draws) {
    const state = mesh.userData.pmndrsGlyphSlug as SlugDrawState | undefined;
    if (state === undefined) continue;
    const { buffer } = state.glyphs;
    const unread = state.glyphs.take(...drawnRecords(mesh));
    for (let index = 0; index < unread.length; index += 2) {
      state.page.use(buffer.array as Uint32Array, unread[index]!, unread[index + 1]!, buffer.vectorWidth);
    }
  }
}
