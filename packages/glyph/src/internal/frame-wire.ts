import { textShaperAbi } from '../generated/text-shaper-abi.js';
import type {
  ExclusionId,
  FlowThreadId,
  FontStackHandle,
  InlineObjectId,
  ParagraphId,
  CodecHandle,
  RegionId,
  StyleId,
  PlannerHandle,
} from './glyph-id.js';
import { codecCapabilitySetSelectionId, type CodecCapabilitySetSelection } from './codec-capability-selection.js';

const MAX_U32 = 0xffff_ffff;
export const MAX_TEXT_ENGINE_OUTPUT_BYTES: number = 64 * 1024 * 1024;
const encoder = new TextEncoder();

export interface PlannerFrameLimits {
  readonly maxParagraphs: number;
  readonly maxClusters: number;
  readonly maxLines: number;
  readonly maxRegions: number;
  readonly maxExclusions: number;
  readonly maxInlineObjects: number;
  readonly maxSlotsPerBand: number;
  readonly maxOutputBytes: number;
}

export type PlannerParagraphMutation =
  | { readonly opcode: 'upsert'; readonly paragraphId: ParagraphId; readonly order: number }
  | { readonly opcode: 'remove'; readonly paragraphId: ParagraphId };

export interface PlannerParagraphOrderMutation {
  readonly paragraphId: ParagraphId;
  readonly orderScope: number;
  readonly orderRank: number;
}

export interface PlannerTextMutation {
  readonly paragraphId: ParagraphId;
  readonly start: number;
  readonly deleteCount: number;
  readonly insert: string;
}

export interface PlannerFeature {
  readonly tag: string;
  readonly value: number;
  readonly start: number;
  readonly end: number;
}

export interface PlannerDecoration {
  readonly style: 'none' | 'solid' | 'double' | 'dotted' | 'dashed' | 'wavy';
  readonly rgba: number;
  readonly underline?: boolean;
  readonly overline?: boolean;
  readonly lineThrough?: boolean;
  readonly skipInk?: boolean;
  readonly thickness: number;
  readonly offset: number;
}

export interface PlannerStyleValue {
  readonly fontStackHandle?: FontStackHandle;
  readonly materialId?: number;
  readonly language?: string;
  readonly ligatures?: boolean;
  readonly features?: readonly PlannerFeature[];
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly letterSpacing?: number;
  readonly wordSpacing?: number;
  readonly baselineShift?: number;
  readonly rasterPixelRatio?: number;
  readonly direction?: 'auto' | 'ltr' | 'rtl';
  readonly foregroundRgba?: number;
  readonly opacity?: number;
  readonly outline?: Readonly<{ readonly rgba: number; readonly width: number }>;
  readonly shadow?: Readonly<{ readonly rgba: number; readonly offsetX: number; readonly offsetY: number }>;
  readonly decoration?: PlannerDecoration;
}

export type PlannerStyleMutation =
  | { readonly opcode: 'remove'; readonly paragraphId: ParagraphId; readonly styleId: StyleId }
  | {
      readonly opcode: 'upsert';
      readonly paragraphId: ParagraphId;
      readonly styleId: StyleId;
      readonly cascadeOrder: number;
      readonly start: number;
      readonly end: number;
      readonly root?: boolean;
      readonly value: PlannerStyleValue;
    };

export interface PlannerConstraint {
  readonly paragraphId: ParagraphId;
  readonly flowThreadId: FlowThreadId;
  readonly geometryRevision: number;
  readonly width: number;
  readonly height: number;
  readonly viewportBlockStart: number;
  readonly viewportBlockEnd: number;
  readonly resumeBlockOffset: number;
  readonly maxLines: number;
  readonly regionStart: number;
  readonly resumeCluster: number;
  readonly regionCount: number;
  readonly resumeRegion: number;
  readonly widthMode: 'unconstrained' | 'at-most' | 'exact';
  readonly heightMode: 'unconstrained' | 'at-most' | 'exact';
  readonly wrap: 'none' | 'word' | 'character';
  readonly align: 'start' | 'center' | 'end' | 'justify';
  readonly overflow: 'visible' | 'clip' | 'ellipsis';
  readonly blockAlign: 'start' | 'center' | 'end';
  /** Extra inline offset for the paragraph's first line, in paragraph-local units. */
  readonly firstLineIndent?: number;
  /** Block-axis space inserted before the paragraph's first line. */
  readonly spaceBefore?: number;
  /** Block-axis space added after the paragraph's final line. */
  readonly spaceAfter?: number;
  /** Justification bounds on each word space as multiples of its natural advance: min in (0, 1], max ≥ 1. Deficit beyond max spills into capped letter-space expansion. */
  readonly justify?: {
    readonly minWordSpaceRatio?: number;
    readonly maxWordSpaceRatio?: number;
    readonly letterSpaceExpansion?: number;
  };
  /** Whether the final and hard-broken lines also justify. Defaults to 'auto'. */
  readonly lastLine?: 'auto' | 'justify';
  /** Same-source shaping-safe drop-cap layout. */
  readonly dropCap?: {
    readonly lines: number;
    readonly align?: 'text-top' | 'baseline';
    readonly side?: 'inline-start' | 'inline-end';
    readonly marginInline?: number;
    readonly marginBlock?: number;
    readonly contour?: readonly PlannerFlowVertex[];
  };
}

export interface PlannerFlowVertex {
  readonly inline: number;
  readonly block: number;
}

export interface PlannerRegion {
  readonly id: RegionId;
  readonly geometryRevision: number;
  /** Stable compact slot in the renderer-owned region transform table. */
  readonly transformIndex: number;
  readonly shape: 'rectangle' | 'polygon';
  readonly vertices?: readonly PlannerFlowVertex[];
  readonly exclusionStart: number;
  readonly exclusionCount: number;
  readonly writingMode: 'horizontal-tb' | 'vertical-rl' | 'vertical-lr';
  readonly textOrientation: 'mixed' | 'upright' | 'sideways';
  readonly inlineStart: number;
  readonly blockStart: number;
  readonly inlineEnd: number;
  readonly blockEnd: number;
  readonly clipInlineStart: number;
  readonly clipBlockStart: number;
  readonly clipInlineEnd: number;
  readonly clipBlockEnd: number;
}

export interface PlannerExclusion {
  readonly id: ExclusionId;
  readonly regionId: RegionId;
  readonly geometryRevision: number;
  readonly shape: 'rectangle' | 'polygon';
  readonly vertices?: readonly PlannerFlowVertex[];
  readonly wrapSide: 'both' | 'inline-start' | 'inline-end' | 'largest';
  readonly inlineStart: number;
  readonly blockStart: number;
  readonly inlineEnd: number;
  readonly blockEnd: number;
  readonly marginInline: number;
  readonly marginBlock: number;
}

export interface PlannerInlineObject {
  readonly paragraphId: ParagraphId;
  readonly id: InlineObjectId;
  readonly contentRevision: number;
  readonly textOffset: number;
  readonly materialId: number;
  readonly resourceId: number;
  readonly resourceGeneration: number;
  readonly inlineExtent: number;
  readonly blockExtent: number;
  readonly baselineOffset: number;
  readonly marginInlineStart: number;
  readonly marginInlineEnd: number;
  readonly marginBlockStart: number;
  readonly marginBlockEnd: number;
  readonly baselineAlignment: 'alphabetic' | 'text-top' | 'middle' | 'text-bottom';
}

export interface PlannerFrameUpdate {
  readonly rootId: PlannerHandle;
  readonly codecHandle: CodecHandle;
  /** Opaque multi-profile selection; omit it to use the codec's first profile. */
  readonly capabilitySet?: CodecCapabilitySetSelection;
  readonly expectedEngineRevision: number;
  readonly consumedRevision: number;
  readonly acknowledgedPublicationGeneration: number;
  readonly semanticViewMask?: number;
  readonly compositingIndependent?: boolean;
  /**
   * The transform table this publication delivers differs from the one the renderer last accepted. Draw records
   * name transforms only by identity, so the engine publishes its bindings even when every record is unchanged and
   * the renderer receives the display list that carries the table.
   */
  readonly publishBindings?: boolean;
  readonly limits: PlannerFrameLimits;
  readonly paragraphMutations?: readonly PlannerParagraphMutation[];
  readonly paragraphOrderMutations?: readonly PlannerParagraphOrderMutation[];
  readonly textMutations?: readonly PlannerTextMutation[];
  readonly styleMutations?: readonly PlannerStyleMutation[];
  readonly constraints?: readonly PlannerConstraint[];
  readonly regions?: readonly PlannerRegion[];
  readonly exclusions?: readonly PlannerExclusion[];
  readonly inlineObjects?: readonly PlannerInlineObject[];
}

/** @internal One validated frame encoding that can write directly into a retained request arena. */
export interface PreparedPlannerFrameUpdate {
  readonly byteLength: number;
  readonly singleTextMutation: boolean;
  readonly frame: PlannerFrameUpdate;
  readonly paragraphMutations: readonly PlannerParagraphMutation[];
  readonly paragraphOrderMutations: readonly PlannerParagraphOrderMutation[];
  readonly textMutations: readonly PlannerTextMutation[];
  readonly styleMutations: readonly PlannerStyleMutation[];
  readonly constraints: readonly PlannerConstraint[];
  readonly regions: readonly PlannerRegion[];
  readonly exclusions: readonly PlannerExclusion[];
  readonly inlineObjects: readonly PlannerInlineObject[];
  readonly offsets: HeaderOffsets;
  readonly textPayloads: readonly number[];
  readonly languageBytes: readonly Uint8Array[];
  readonly languageOffsets: readonly number[];
  readonly featureOffsets: readonly number[];
  readonly regionVertexOffsets: readonly number[];
  readonly exclusionVertexOffsets: readonly number[];
  readonly dropCapVertexOffsets: readonly number[];
}

/** @internal One transport's reusable offset storage; prepared frames must be written before its next prepare. */
export interface PlannerFrameScratch {
  readonly textPayloads: number[];
  readonly languageBytes: Uint8Array[];
  readonly languageOffsets: number[];
  readonly featureOffsets: number[];
  readonly regionVertexOffsets: number[];
  readonly exclusionVertexOffsets: number[];
  readonly dropCapVertexOffsets: number[];
}

const EMPTY_BYTES = new Uint8Array();

/** @internal Create offset storage for one synchronous frame write. */
export function createPlannerFrameScratch(): PlannerFrameScratch {
  return {
    textPayloads: [],
    languageBytes: [],
    languageOffsets: [],
    featureOffsets: [],
    regionVertexOffsets: [],
    exclusionVertexOffsets: [],
    dropCapVertexOffsets: [],
  };
}

/** @internal Release encoded language payloads after writing, including on a failed write. */
export function clearPlannerFrameScratch(scratch: PlannerFrameScratch): void {
  scratch.languageBytes.length = 0;
}

/** @internal Prepare one package-owned frame without allocating its final wire buffer. */
export function preparePlannerFrameUpdate(
  frame: PlannerFrameUpdate,
  scratch: PlannerFrameScratch = createPlannerFrameScratch(),
): PreparedPlannerFrameUpdate {
  const abi = textShaperAbi;
  const request = abi.layouts.engineUpdateRequest;
  const paragraphMutations = frame.paragraphMutations ?? [];
  const paragraphOrderMutations = frame.paragraphOrderMutations ?? [];
  const textMutations = frame.textMutations ?? [];
  const styleMutations = frame.styleMutations ?? [];
  const constraints = frame.constraints ?? [];
  const regions = frame.regions ?? [];
  const exclusions = frame.exclusions ?? [];
  const inlineObjects = frame.inlineObjects ?? [];
  const singleTextMutation =
    textMutations.length === 1 &&
    paragraphMutations.length === 0 &&
    paragraphOrderMutations.length === 0 &&
    styleMutations.length === 0 &&
    constraints.length === 0 &&
    regions.length === 0 &&
    exclusions.length === 0 &&
    inlineObjects.length === 0;
  let cursor: number = request.size;
  const allocate = (count: number, stride: number, alignment: number, label: string): number => {
    if (count === 0) return 0;
    const offset = align(cursor, alignment);
    cursor = checkedAdd(offset, checkedProduct(count, stride, label), label);
    return offset;
  };
  let paragraphOffset = 0;
  let paragraphOrderOffset = 0;
  if (!singleTextMutation) {
    paragraphOffset = allocate(
      paragraphMutations.length,
      abi.layouts.engineParagraphMutation.size,
      abi.layouts.engineParagraphMutation.alignment,
      'paragraph mutations',
    );
    paragraphOrderOffset = allocate(
      paragraphOrderMutations.length,
      abi.layouts.engineParagraphOrderMutation.size,
      abi.layouts.engineParagraphOrderMutation.alignment,
      'paragraph order mutations',
    );
  }
  const textOffset = allocate(textMutations.length, abi.layouts.engineTextMutation.size, 4, 'text mutations');
  let styleOffset = 0;
  let constraintOffset = 0;
  let regionOffset = 0;
  let exclusionOffset = 0;
  let inlineObjectOffset = 0;
  if (!singleTextMutation) {
    styleOffset = allocate(styleMutations.length, abi.layouts.engineStyleMutation.size, 4, 'style mutations');
    constraintOffset = allocate(constraints.length, abi.layouts.engineConstraint.size, 4, 'constraints');
    regionOffset = allocate(regions.length, abi.layouts.engineRegion.size, 4, 'regions');
    exclusionOffset = allocate(exclusions.length, abi.layouts.engineExclusion.size, 4, 'exclusions');
    inlineObjectOffset = allocate(inlineObjects.length, abi.layouts.engineInlineObject.size, 4, 'inline objects');
  }
  const {
    textPayloads,
    languageBytes,
    languageOffsets,
    featureOffsets,
    regionVertexOffsets,
    exclusionVertexOffsets,
    dropCapVertexOffsets,
  } = scratch;
  textPayloads.length = textMutations.length;
  for (let index = 0; index < textMutations.length; index++) {
    textPayloads[index] = allocate(textMutations[index]!.insert.length, 2, 2, 'text mutation payload');
  }
  if (singleTextMutation) {
    languageBytes.length = 0;
    languageOffsets.length = 0;
    featureOffsets.length = 0;
    regionVertexOffsets.length = 0;
    exclusionVertexOffsets.length = 0;
    dropCapVertexOffsets.length = 0;
  } else {
    languageBytes.length = styleMutations.length;
    for (let index = 0; index < styleMutations.length; index++) {
      const mutation = styleMutations[index]!;
      languageBytes[index] =
        mutation.opcode === 'upsert' && mutation.value.language !== undefined
          ? encoder.encode(mutation.value.language)
          : EMPTY_BYTES;
    }
    // Keep each record's payloads together in the monotonic allocation stream; producer tests prove disjoint ranges,
    // while the runtime parser checks each borrowed slice.
    languageOffsets.length = styleMutations.length;
    featureOffsets.length = styleMutations.length;
    for (let index = 0; index < styleMutations.length; index++) {
      const mutation = styleMutations[index]!;
      languageOffsets[index] = allocate(languageBytes[index]!.length, 1, 1, 'style language');
      featureOffsets[index] = allocate(
        mutation.opcode === 'upsert' ? (mutation.value.features?.length ?? 0) : 0,
        abi.layouts.feature.size,
        abi.layouts.feature.alignment,
        'style features',
      );
    }
    regionVertexOffsets.length = regions.length;
    for (let index = 0; index < regions.length; index++) {
      regionVertexOffsets[index] = allocate(
        regions[index]!.vertices?.length ?? 0,
        abi.layouts.engineFlowVertex.size,
        4,
        'region vertices',
      );
    }
    exclusionVertexOffsets.length = exclusions.length;
    for (let index = 0; index < exclusions.length; index++) {
      exclusionVertexOffsets[index] = allocate(
        exclusions[index]!.vertices?.length ?? 0,
        abi.layouts.engineFlowVertex.size,
        4,
        'exclusion vertices',
      );
    }
    dropCapVertexOffsets.length = constraints.length;
    for (let index = 0; index < constraints.length; index++) {
      dropCapVertexOffsets[index] = allocate(
        constraints[index]!.dropCap?.contour?.length ?? 0,
        abi.layouts.engineFlowVertex.size,
        4,
        'drop cap vertices',
      );
    }
  }
  return {
    byteLength: cursor,
    singleTextMutation,
    frame,
    paragraphMutations,
    paragraphOrderMutations,
    textMutations,
    styleMutations,
    constraints,
    regions,
    exclusions,
    inlineObjects,
    offsets: {
      textOffset,
      paragraphOffset,
      paragraphOrderOffset,
      styleOffset,
      constraintOffset,
      regionOffset,
      exclusionOffset,
      inlineObjectOffset,
    },
    textPayloads,
    languageBytes,
    languageOffsets,
    featureOffsets,
    regionVertexOffsets,
    exclusionVertexOffsets,
    dropCapVertexOffsets,
  };
}

/** @internal Write one prepared frame into an exact retained request-arena slice. */
export function writePreparedPlannerFrameUpdate(
  prepared: PreparedPlannerFrameUpdate,
  bytes: Uint8Array,
  boundView?: DataView,
): void {
  // An owned target is exactly the request; a bound arena view spans the whole arena and outlives the request.
  if (
    !(bytes instanceof Uint8Array) ||
    (boundView === undefined ? bytes.byteLength !== prepared.byteLength : bytes.byteLength < prepared.byteLength)
  ) {
    throw new RangeError(`planner frame target must contain exactly ${prepared.byteLength} bytes`);
  }
  const view = boundView ?? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  clearUnwrittenBytes(prepared, bytes);
  writeHeader(view, prepared.frame, prepared.byteLength, prepared.offsets);
  if (prepared.singleTextMutation) {
    writeTextMutations(view, prepared.offsets.textOffset, prepared.textMutations, prepared.textPayloads);
    return;
  }
  writeParagraphMutations(view, prepared.offsets.paragraphOffset, prepared.paragraphMutations);
  writeParagraphOrderMutations(view, prepared.offsets.paragraphOrderOffset, prepared.paragraphOrderMutations);
  writeTextMutations(view, prepared.offsets.textOffset, prepared.textMutations, prepared.textPayloads);
  writeStyleMutations(
    view,
    bytes,
    prepared.offsets.styleOffset,
    prepared.styleMutations,
    prepared.languageBytes,
    prepared.languageOffsets,
    prepared.featureOffsets,
  );
  writeConstraints(view, prepared.offsets.constraintOffset, prepared.constraints, prepared.dropCapVertexOffsets);
  writeRegions(view, prepared.offsets.regionOffset, prepared.regions, prepared.regionVertexOffsets);
  writeExclusions(view, prepared.offsets.exclusionOffset, prepared.exclusions, prepared.exclusionVertexOffsets);
  writeInlineObjects(view, prepared.offsets.inlineObjectOffset, prepared.inlineObjects);
}

/**
 * Zeroes the request's padding and reserved fields. Text payloads are written unit for unit afterwards, so the
 * largest part of an edit request is not written twice.
 */
function clearUnwrittenBytes(prepared: PreparedPlannerFrameUpdate, bytes: Uint8Array): void {
  let cursor = 0;
  for (let index = 0; index < prepared.textMutations.length; index += 1) {
    const start = prepared.textPayloads[index]!;
    // Payloads are allocated in mutation order; anything else falls back to clearing the whole request.
    if (start < cursor) {
      cursor = 0;
      break;
    }
    bytes.fill(0, cursor, start);
    cursor = start + prepared.textMutations[index]!.insert.length * 2;
  }
  bytes.fill(0, cursor, prepared.byteLength);
}

/** @internal Serialize one package-owned frame; tests use this owned copy as the direct-arena wire oracle. */
export function compilePlannerFrameUpdate(frame: PlannerFrameUpdate): Uint8Array {
  const prepared = preparePlannerFrameUpdate(frame);
  const bytes = new Uint8Array(prepared.byteLength);
  writePreparedPlannerFrameUpdate(prepared, bytes);
  return bytes;
}

interface HeaderOffsets {
  readonly paragraphOffset: number;
  readonly paragraphOrderOffset: number;
  readonly textOffset: number;
  readonly styleOffset: number;
  readonly constraintOffset: number;
  readonly regionOffset: number;
  readonly exclusionOffset: number;
  readonly inlineObjectOffset: number;
}

function writeHeader(view: DataView, frame: PlannerFrameUpdate, byteLength: number, offsets: HeaderOffsets): void {
  const layout = textShaperAbi.layouts.engineUpdateRequest;
  const limits = frame.limits;
  view.setUint32(
    layout.flags,
    (frame.compositingIndependent === true ? textShaperAbi.engine.frameFlags.compositingIndependent : 0) |
      (frame.publishBindings === true ? textShaperAbi.engine.frameFlags.publishBindings : 0),
    true,
  );
  view.setUint32(layout.abiVersion, u32(textShaperAbi.version, 'abiVersion'), true);
  view.setUint32(layout.byteLength, u32(byteLength, 'byteLength'), true);
  view.setUint32(layout.rootId, u32(frame.rootId, 'rootId'), true);
  view.setUint32(layout.expectedEngineRevision, u32(frame.expectedEngineRevision, 'expectedEngineRevision'), true);
  view.setUint32(layout.consumedRevision, u32(frame.consumedRevision, 'consumedRevision'), true);
  view.setUint32(
    layout.acknowledgedPublicationGeneration,
    u32(frame.acknowledgedPublicationGeneration, 'acknowledgedPublicationGeneration'),
    true,
  );
  view.setUint32(layout.codecHandle, u32(frame.codecHandle, 'codecHandle'), true);
  view.setUint32(
    layout.capabilitySet,
    u32(
      frame.capabilitySet === undefined ? 1 : codecCapabilitySetSelectionId(frame.capabilitySet, frame.codecHandle),
      'capabilitySet',
    ),
    true,
  );
  view.setUint32(layout.semanticViewMask, u32(frame.semanticViewMask ?? 0, 'semanticViewMask'), true);
  view.setUint32(layout.maxParagraphs, u32(limits.maxParagraphs, 'maxParagraphs'), true);
  view.setUint32(layout.maxClusters, u32(limits.maxClusters, 'maxClusters'), true);
  view.setUint32(layout.maxLines, u32(limits.maxLines, 'maxLines'), true);
  view.setUint32(layout.maxRegions, u32(limits.maxRegions, 'maxRegions'), true);
  view.setUint32(layout.maxExclusions, u32(limits.maxExclusions, 'maxExclusions'), true);
  view.setUint32(layout.maxInlineObjects, u32(limits.maxInlineObjects, 'maxInlineObjects'), true);
  view.setUint32(layout.maxSlotsPerBand, u32(limits.maxSlotsPerBand, 'maxSlotsPerBand'), true);
  view.setUint32(layout.maxOutputBytes, u32(limits.maxOutputBytes, 'maxOutputBytes'), true);
  view.setUint32(layout.paragraphMutationsOffset, u32(offsets.paragraphOffset, 'paragraphMutationsOffset'), true);
  view.setUint32(
    layout.paragraphMutationCount,
    u32(frame.paragraphMutations?.length ?? 0, 'paragraphMutationCount'),
    true,
  );
  view.setUint32(
    layout.paragraphOrderMutationsOffset,
    u32(offsets.paragraphOrderOffset, 'paragraphOrderMutationsOffset'),
    true,
  );
  view.setUint32(
    layout.paragraphOrderMutationCount,
    u32(frame.paragraphOrderMutations?.length ?? 0, 'paragraphOrderMutationCount'),
    true,
  );
  view.setUint32(layout.textMutationsOffset, u32(offsets.textOffset, 'textMutationsOffset'), true);
  view.setUint32(layout.textMutationCount, u32(frame.textMutations?.length ?? 0, 'textMutationCount'), true);
  view.setUint32(layout.styleMutationsOffset, u32(offsets.styleOffset, 'styleMutationsOffset'), true);
  view.setUint32(layout.styleMutationCount, u32(frame.styleMutations?.length ?? 0, 'styleMutationCount'), true);
  view.setUint32(layout.constraintsOffset, u32(offsets.constraintOffset, 'constraintsOffset'), true);
  view.setUint32(layout.constraintCount, u32(frame.constraints?.length ?? 0, 'constraintCount'), true);
  view.setUint32(layout.regionsOffset, u32(offsets.regionOffset, 'regionsOffset'), true);
  view.setUint32(layout.regionCount, u32(frame.regions?.length ?? 0, 'regionCount'), true);
  view.setUint32(layout.exclusionsOffset, u32(offsets.exclusionOffset, 'exclusionsOffset'), true);
  view.setUint32(layout.exclusionCount, u32(frame.exclusions?.length ?? 0, 'exclusionCount'), true);
  view.setUint32(layout.inlineObjectsOffset, u32(offsets.inlineObjectOffset, 'inlineObjectsOffset'), true);
  view.setUint32(layout.inlineObjectCount, u32(frame.inlineObjects?.length ?? 0, 'inlineObjectCount'), true);
  view.setUint32(layout.codecParametersOffset, u32(0, 'codecParametersOffset'), true);
  view.setUint32(layout.codecParametersLength, u32(0, 'codecParametersLength'), true);
}

function writeParagraphMutations(
  view: DataView,
  tableOffset: number,
  mutations: readonly PlannerParagraphMutation[],
): void {
  const layout = textShaperAbi.layouts.engineParagraphMutation;
  const opcodes = textShaperAbi.engine.paragraphMutationOpcodes;
  for (const [index, mutation] of mutations.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint8(offset + layout.opcode, enumValue(opcodes, mutation.opcode, 'paragraph mutation opcode'));
    view.setUint32(offset + layout.paragraphId, u32(mutation.paragraphId, 'paragraph ID'), true);
    if (mutation.opcode === 'upsert') {
      view.setUint32(offset + layout.order, u32(mutation.order, 'paragraph order'), true);
    }
  }
}

function writeParagraphOrderMutations(
  view: DataView,
  tableOffset: number,
  mutations: readonly PlannerParagraphOrderMutation[],
): void {
  const layout = textShaperAbi.layouts.engineParagraphOrderMutation;
  for (const [index, mutation] of mutations.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.paragraphId, u32(mutation.paragraphId, 'paragraph ID'), true);
    view.setUint32(offset + layout.orderScope, u32(mutation.orderScope, 'paragraph order scope'), true);
    if (!Number.isFinite(mutation.orderRank)) throw new RangeError('paragraph order rank must be finite');
    view.setFloat64(offset + layout.orderRank, mutation.orderRank, true);
  }
}

function writeTextMutations(
  view: DataView,
  tableOffset: number,
  mutations: readonly PlannerTextMutation[],
  payloadOffsets: readonly number[],
): void {
  const layout = textShaperAbi.layouts.engineTextMutation;
  for (const [index, mutation] of mutations.entries()) {
    const offset = tableOffset + index * layout.size;
    const payloadOffset = payloadOffsets[index]!;
    view.setUint8(offset + layout.opcode, textShaperAbi.engine.textMutationOpcodes.replaceUtf16);
    view.setUint8(offset + layout.encoding, textShaperAbi.engine.textEncodings.utf16Le);
    view.setUint32(offset + layout.paragraphId, u32(mutation.paragraphId, 'paragraph ID'), true);
    view.setUint32(offset + layout.textStart, u32(mutation.start, 'text mutation start'), true);
    view.setUint32(offset + layout.deleteCount, u32(mutation.deleteCount, 'text mutation delete count'), true);
    view.setUint32(offset + layout.insertOffset, payloadOffset, true);
    view.setUint32(offset + layout.insertCount, u32(mutation.insert.length, 'text mutation insert count'), true);
    writeUtf16Payload(view, payloadOffset, mutation.insert);
  }
}

function writeUtf16Payload(view: DataView, offset: number, text: string): void {
  let unit = 0;
  for (; unit + 1 < text.length; unit += 2) {
    view.setUint32(offset + unit * 2, text.charCodeAt(unit) | (text.charCodeAt(unit + 1) << 16), true);
  }
  if (unit < text.length) view.setUint16(offset + unit * 2, text.charCodeAt(unit), true);
}

function writeStyleMutations(
  view: DataView,
  bytes: Uint8Array,
  tableOffset: number,
  mutations: readonly PlannerStyleMutation[],
  languages: readonly Uint8Array[],
  languageOffsets: readonly number[],
  featureOffsets: readonly number[],
): void {
  const layout = textShaperAbi.layouts.engineStyleMutation;
  for (const [index, mutation] of mutations.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.paragraphId, mutation.paragraphId, true);
    view.setUint32(offset + layout.styleId, mutation.styleId, true);
    if (mutation.opcode === 'remove') {
      view.setUint8(offset + layout.opcode, textShaperAbi.engine.styleMutationOpcodes.remove);
      continue;
    }
    const value = mutation.value;
    const fields = textShaperAbi.engine.styleFields;
    const fieldMask =
      present(value.fontStackHandle, fields.fontStack) |
      present(value.materialId, fields.material) |
      present(value.language, fields.language) |
      present(value.ligatures, fields.ligatures) |
      present(value.features, fields.features) |
      present(value.fontSize, fields.fontSize) |
      present(value.lineHeight, fields.lineHeight) |
      present(value.letterSpacing, fields.letterSpacing) |
      present(value.wordSpacing, fields.wordSpacing) |
      present(value.baselineShift, fields.baselineShift) |
      present(value.rasterPixelRatio, fields.rasterPixelRatio) |
      present(value.direction, fields.direction) |
      present(value.foregroundRgba, fields.foreground) |
      present(value.opacity, fields.opacity) |
      present(value.outline, fields.outline) |
      present(value.shadow, fields.shadow) |
      present(value.decoration, fields.decoration);
    view.setUint8(offset + layout.opcode, textShaperAbi.engine.styleMutationOpcodes.upsert);
    view.setUint8(offset + layout.direction, direction(value.direction));
    const flags = textShaperAbi.engine.styleFlags;
    view.setUint8(
      offset + layout.flags,
      (mutation.root === true ? flags.root : 0) | (value.ligatures === true ? flags.ligatures : 0),
    );
    view.setUint32(offset + layout.cascadeOrder, mutation.cascadeOrder, true);
    view.setUint32(offset + layout.fieldMask, fieldMask, true);
    view.setUint32(offset + layout.textStart, mutation.start, true);
    view.setUint32(offset + layout.textEnd, mutation.end, true);
    writeOptionalU32(view, offset + layout.fontStackHandle, value.fontStackHandle);
    writeOptionalU32(view, offset + layout.materialId, value.materialId);
    const language = languages[index]!;
    view.setUint32(offset + layout.languageOffset, languageOffsets[index]!, true);
    view.setUint16(offset + layout.languageLength, u16(language.length, 'language byte length'), true);
    bytes.set(language, languageOffsets[index]!);
    const features = value.features ?? [];
    const featureOffset = featureOffsets[index]!;
    view.setUint16(offset + layout.featureCount, u16(features.length, 'feature count'), true);
    view.setUint32(offset + layout.featuresOffset, featureOffset, true);
    writeFeatures(view, featureOffset, features);
    writeOptionalF32(view, offset + layout.fontSize, value.fontSize);
    writeOptionalF32(view, offset + layout.lineHeight, value.lineHeight);
    writeOptionalF32(view, offset + layout.letterSpacing, value.letterSpacing);
    writeOptionalF32(view, offset + layout.wordSpacing, value.wordSpacing);
    writeOptionalF32(view, offset + layout.baselineShift, value.baselineShift);
    writeOptionalF32(view, offset + layout.rasterPixelRatio, value.rasterPixelRatio);
    writeOptionalU32(view, offset + layout.foregroundRgba, value.foregroundRgba);
    writeOptionalF32(view, offset + layout.opacity, value.opacity);
    writeOptionalU32(view, offset + layout.outlineRgba, value.outline?.rgba);
    writeOptionalF32(view, offset + layout.outlineWidth, value.outline?.width);
    writeOptionalU32(view, offset + layout.shadowRgba, value.shadow?.rgba);
    writeOptionalF32(view, offset + layout.shadowOffsetX, value.shadow?.offsetX);
    writeOptionalF32(view, offset + layout.shadowOffsetY, value.shadow?.offsetY);
    writeDecoration(view, offset, value.decoration);
  }
}

function writeFeatures(view: DataView, tableOffset: number, features: readonly PlannerFeature[]): void {
  const layout = textShaperAbi.layouts.feature;
  for (const [index, feature] of features.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.tag, packTag(feature.tag), true);
    view.setUint32(offset + layout.value, feature.value, true);
    view.setUint32(offset + layout.start, feature.start, true);
    view.setUint32(offset + layout.end, feature.end, true);
  }
}

function writeDecoration(view: DataView, offset: number, decoration: PlannerDecoration | undefined): void {
  if (decoration === undefined) return;
  const layout = textShaperAbi.layouts.engineStyleMutation;
  const styles = textShaperAbi.engine.decorationStyles;
  const flags = textShaperAbi.engine.decorationFlags;
  view.setUint8(offset + layout.decorationStyle, styles[decoration.style]);
  view.setUint32(offset + layout.decorationRgba, decoration.rgba, true);
  view.setUint32(
    offset + layout.decorationFlags,
    (decoration.underline === true ? flags.underline : 0) |
      (decoration.overline === true ? flags.overline : 0) |
      (decoration.lineThrough === true ? flags.lineThrough : 0) |
      (decoration.skipInk === true ? flags.skipInk : 0),
    true,
  );
  view.setFloat32(offset + layout.decorationThickness, decoration.thickness, true);
  view.setFloat32(offset + layout.decorationOffset, decoration.offset, true);
}

function writeConstraints(
  view: DataView,
  tableOffset: number,
  constraints: readonly PlannerConstraint[],
  dropCapVertexOffsets: readonly number[],
): void {
  const layout = textShaperAbi.layouts.engineConstraint;
  const engine = textShaperAbi.engine;
  for (const [index, value] of constraints.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.paragraphId, u32(value.paragraphId, 'paragraph ID'), true);
    for (const [field, number] of [
      ['flowThreadId', value.flowThreadId],
      ['geometryRevision', value.geometryRevision],
      ['maxLines', value.maxLines],
      ['regionStart', value.regionStart],
      ['resumeCluster', value.resumeCluster],
    ] as const) {
      view.setUint32(offset + layout[field], u32(number, field), true);
    }
    view.setUint16(offset + layout.regionCount, u16(value.regionCount, 'constraint region count'), true);
    view.setUint16(offset + layout.resumeRegion, u16(value.resumeRegion, 'constraint resume region'), true);
    for (const [field, number] of [
      ['width', value.width],
      ['height', value.height],
      ['viewportBlockStart', value.viewportBlockStart],
      ['viewportBlockEnd', value.viewportBlockEnd],
      ['resumeBlockOffset', value.resumeBlockOffset],
    ] as const) {
      view.setFloat32(offset + layout[field], finite(number, field), true);
    }
    view.setUint8(offset + layout.widthMode, axisMode(value.widthMode));
    view.setUint8(offset + layout.heightMode, axisMode(value.heightMode));
    view.setUint8(offset + layout.wrap, enumValue(engine.wrapModes, value.wrap, 'constraint wrap'));
    view.setUint8(offset + layout.align, enumValue(engine.inlineAlignments, value.align, 'constraint align'));
    view.setUint8(offset + layout.overflow, enumValue(engine.overflowModes, value.overflow, 'constraint overflow'));
    view.setUint8(
      offset + layout.blockAlign,
      enumValue(engine.blockAlignments, value.blockAlign, 'constraint blockAlign'),
    );
    for (const [field, number] of [
      ['firstLineIndent', value.firstLineIndent ?? 0],
      ['spaceBefore', value.spaceBefore ?? 0],
      ['spaceAfter', value.spaceAfter ?? 0],
      ['justifyMinWordSpaceRatio', value.justify?.minWordSpaceRatio ?? 0],
      ['justifyMaxWordSpaceRatio', value.justify?.maxWordSpaceRatio ?? 0],
      ['justifyLetterSpaceExpansion', value.justify?.letterSpaceExpansion ?? 0],
    ] as const) {
      view.setFloat32(offset + layout[field], finite(number, field), true);
    }
    view.setUint8(
      offset + layout.lastLine,
      enumValue(engine.lastLinePolicies, value.lastLine ?? 'auto', 'constraint lastLine'),
    );
    view.setUint8(offset + layout.dropCapLines, u8(value.dropCap?.lines ?? 0, 'constraint dropCap lines'));
    view.setUint8(
      offset + layout.dropCapAlignment,
      value.dropCap === undefined ? 0 : dropCapAlignment(value.dropCap.align ?? 'text-top'),
    );
    view.setUint8(
      offset + layout.dropCapSide,
      value.dropCap === undefined ? 0 : dropCapSide(value.dropCap.side ?? 'inline-start'),
    );
    view.setFloat32(
      offset + layout.dropCapMarginInline,
      finite(value.dropCap?.marginInline ?? 0, 'constraint dropCap inline margin'),
      true,
    );
    view.setFloat32(
      offset + layout.dropCapMarginBlock,
      finite(value.dropCap?.marginBlock ?? 0, 'constraint dropCap block margin'),
      true,
    );
    const contour = value.dropCap?.contour ?? [];
    view.setUint32(offset + layout.dropCapVerticesOffset, dropCapVertexOffsets[index]!, true);
    view.setUint16(offset + layout.dropCapVertexCount, u16(contour.length, 'constraint dropCap vertex count'), true);
    view.setUint16(offset + layout.dropCapReserved, 0, true);
    writeVertices(view, dropCapVertexOffsets[index]!, contour);
  }
}

function writeRegions(
  view: DataView,
  tableOffset: number,
  regions: readonly PlannerRegion[],
  vertexOffsets: readonly number[],
): void {
  const layout = textShaperAbi.layouts.engineRegion;
  for (const [index, value] of regions.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.id, u32(value.id, 'region ID'), true);
    view.setUint32(offset + layout.geometryRevision, u32(value.geometryRevision, 'region geometry revision'), true);
    view.setUint32(offset + layout.transformIndex, u32(value.transformIndex, 'region transform index'), true);
    view.setUint32(offset + layout.verticesOffset, vertexOffsets[index]!, true);
    view.setUint16(offset + layout.vertexCount, u16(value.vertices?.length ?? 0, 'region vertex count'), true);
    view.setUint16(offset + layout.exclusionStart, u16(value.exclusionStart, 'region exclusion start'), true);
    view.setUint16(offset + layout.exclusionCount, u16(value.exclusionCount, 'region exclusion count'), true);
    view.setUint8(offset + layout.shape, enumValue(textShaperAbi.engine.flowShapeKinds, value.shape, 'region shape'));
    view.setUint8(offset + layout.writingMode, writingMode(value.writingMode));
    view.setUint8(offset + layout.textOrientation, textOrientation(value.textOrientation));
    writeBounds(view, offset, layout, value);
    writeVertices(view, vertexOffsets[index]!, value.vertices ?? []);
  }
}

function writeExclusions(
  view: DataView,
  tableOffset: number,
  exclusions: readonly PlannerExclusion[],
  vertexOffsets: readonly number[],
): void {
  const layout = textShaperAbi.layouts.engineExclusion;
  for (const [index, value] of exclusions.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.id, u32(value.id, 'exclusion ID'), true);
    view.setUint32(offset + layout.regionId, u32(value.regionId, 'exclusion region ID'), true);
    view.setUint32(offset + layout.geometryRevision, u32(value.geometryRevision, 'exclusion geometry revision'), true);
    view.setUint32(offset + layout.verticesOffset, vertexOffsets[index]!, true);
    view.setUint16(offset + layout.vertexCount, u16(value.vertices?.length ?? 0, 'exclusion vertex count'), true);
    view.setUint8(
      offset + layout.shape,
      enumValue(textShaperAbi.engine.flowShapeKinds, value.shape, 'exclusion shape'),
    );
    view.setUint8(offset + layout.wrapSide, exclusionWrap(value.wrapSide));
    writeBounds(view, offset, layout, value);
    view.setFloat32(offset + layout.marginInline, finite(value.marginInline, 'exclusion inline margin'), true);
    view.setFloat32(offset + layout.marginBlock, finite(value.marginBlock, 'exclusion block margin'), true);
    writeVertices(view, vertexOffsets[index]!, value.vertices ?? []);
  }
}

function writeBounds(
  view: DataView,
  offset: number,
  layout: Record<string, number>,
  value: PlannerRegion | PlannerExclusion,
): void {
  for (const field of ['inlineStart', 'blockStart', 'inlineEnd', 'blockEnd'] as const) {
    view.setFloat32(offset + layout[field]!, finite(value[field], field), true);
  }
  if ('clipInlineStart' in value) {
    view.setFloat32(offset + layout.clipInlineStart!, finite(value.clipInlineStart, 'clipInlineStart'), true);
    view.setFloat32(offset + layout.clipBlockStart!, finite(value.clipBlockStart, 'clipBlockStart'), true);
    view.setFloat32(offset + layout.clipInlineEnd!, finite(value.clipInlineEnd, 'clipInlineEnd'), true);
    view.setFloat32(offset + layout.clipBlockEnd!, finite(value.clipBlockEnd, 'clipBlockEnd'), true);
  }
}

function writeVertices(view: DataView, tableOffset: number, vertices: readonly PlannerFlowVertex[]): void {
  const layout = textShaperAbi.layouts.engineFlowVertex;
  for (const [index, vertex] of vertices.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setFloat32(offset + layout.inline, finite(vertex.inline, 'vertex inline'), true);
    view.setFloat32(offset + layout.block, finite(vertex.block, 'vertex block'), true);
  }
}

function writeInlineObjects(view: DataView, tableOffset: number, objects: readonly PlannerInlineObject[]): void {
  const layout = textShaperAbi.layouts.engineInlineObject;
  for (const [index, value] of objects.entries()) {
    const offset = tableOffset + index * layout.size;
    view.setUint32(offset + layout.paragraphId, u32(value.paragraphId, 'paragraph ID'), true);
    for (const [field, number] of [
      ['id', value.id],
      ['contentRevision', value.contentRevision],
      ['textOffset', value.textOffset],
      ['materialId', value.materialId],
      ['resourceId', value.resourceId],
      ['resourceGeneration', value.resourceGeneration],
    ] as const) {
      view.setUint32(offset + layout[field], u32(number, `inline object ${field}`), true);
    }
    for (const [field, number] of [
      ['inlineExtent', value.inlineExtent],
      ['blockExtent', value.blockExtent],
      ['baselineOffset', value.baselineOffset],
      ['marginInlineStart', value.marginInlineStart],
      ['marginInlineEnd', value.marginInlineEnd],
      ['marginBlockStart', value.marginBlockStart],
      ['marginBlockEnd', value.marginBlockEnd],
    ] as const) {
      view.setFloat32(offset + layout[field], finite(number, `inline object ${field}`), true);
    }
    view.setUint8(offset + layout.baselineAlignment, inlineBaseline(value.baselineAlignment));
  }
}

function present(value: unknown, bit: number): number {
  return value === undefined ? 0 : bit;
}

function writeOptionalU32(view: DataView, offset: number, value: number | undefined): void {
  if (value !== undefined) view.setUint32(offset, value, true);
}

function writeOptionalF32(view: DataView, offset: number, value: number | undefined): void {
  if (value !== undefined) view.setFloat32(offset, value, true);
}

function direction(value: PlannerStyleValue['direction']): number {
  return value === undefined ? 0 : { auto: 0, ltr: 1, rtl: 2 }[value];
}

function axisMode(value: PlannerConstraint['widthMode']): number {
  const modes = textShaperAbi.engine.axisModes;
  if (value === 'at-most') return modes.atMost;
  return enumValue(modes, value, 'constraint axis mode');
}

function writingMode(value: PlannerRegion['writingMode']): number {
  const modes = textShaperAbi.engine.writingModes;
  if (value === 'horizontal-tb') return modes.horizontalTb;
  if (value === 'vertical-rl') return modes.verticalRl;
  if (value === 'vertical-lr') return modes.verticalLr;
  throw new TypeError('region writingMode is invalid');
}

function textOrientation(value: PlannerRegion['textOrientation']): number {
  return enumValue(textShaperAbi.engine.textOrientations, value, 'region textOrientation');
}

function exclusionWrap(value: PlannerExclusion['wrapSide']): number {
  const sides = textShaperAbi.engine.exclusionWrapSides;
  if (value === 'inline-start') return sides.inlineStart;
  if (value === 'inline-end') return sides.inlineEnd;
  return enumValue(sides, value, 'exclusion wrapSide');
}

function inlineBaseline(value: PlannerInlineObject['baselineAlignment']): number {
  const baselines = textShaperAbi.engine.inlineObjectBaselines;
  if (value === 'text-top') return baselines.textTop;
  if (value === 'text-bottom') return baselines.textBottom;
  return enumValue(baselines, value, 'inline object baselineAlignment');
}

function dropCapAlignment(value: NonNullable<PlannerConstraint['dropCap']>['align']): number {
  const alignments = textShaperAbi.engine.dropCapAlignments;
  return value === 'text-top'
    ? alignments.textTop
    : enumValue(alignments, value ?? 'text-top', 'constraint dropCap align');
}

function dropCapSide(value: NonNullable<PlannerConstraint['dropCap']>['side']): number {
  const sides = textShaperAbi.engine.dropCapSides;
  if (value === 'inline-start') return sides.inlineStart;
  if (value === 'inline-end') return sides.inlineEnd;
  throw new TypeError('constraint dropCap side is invalid');
}

function enumValue(values: Readonly<Record<string, number>>, value: string, label: string): number {
  const encoded = values[value];
  if (encoded === undefined) throw new TypeError(`${label} is invalid`);
  return encoded;
}

function packTag(value: string): number {
  let packed = 0;
  for (let index = 0; index < 4; index += 1) {
    packed = (packed << 8) | value.charCodeAt(index);
  }
  return packed >>> 0;
}

function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
  return value;
}

function u8(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xff) throw new RangeError(`${label} must be a u8`);
  return value;
}

function u16(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff) throw new RangeError(`${label} must be a u16`);
  return value;
}

function u32(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_U32) throw new RangeError(`${label} must be a u32`);
  return value;
}

function align(value: number, alignment: number): number {
  return checkedAdd(value, (alignment - (value % alignment)) % alignment, 'aligned frame offset');
}

function checkedProduct(left: number, right: number, label: string): number {
  const value = left * right;
  if (!Number.isSafeInteger(value) || value > MAX_U32) throw new RangeError(`${label} exceeds the frame ABI`);
  return value;
}

function checkedAdd(left: number, right: number, label: string): number {
  const value = left + right;
  if (!Number.isSafeInteger(value) || value > MAX_U32) throw new RangeError(`${label} exceeds the frame ABI`);
  return value;
}
