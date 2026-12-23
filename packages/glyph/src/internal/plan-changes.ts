import type { CodecBufferId } from '../config/codec.js';
import { textShaperAbi } from '../generated/text-shaper-abi.js';
import type { BufferChange, DrawChange, GlyphChanges, ResourceChange, WriteChange } from './device-root.js';
import type { PlanCandidate, RenderPlanReader, RenderPlanTableName } from './render-planner.js';

const {
  engineResource: resourceLayout,
  engineBuffer: bufferLayout,
  enginePatch: patchLayout,
  enginePrimitive: primitiveLayout,
  engineDraw: drawLayout,
  engineRetirement: retirementLayout,
} = textShaperAbi.layouts;
const { patchOpcodes, retirementKinds, internalBufferBindings } = textShaperAbi.engine;
const { scalarTypes } = textShaperAbi.codec;
/** Added to an id that the plan names again, for a draw of its own. */
const NEXT_WITH_SAME_ID = 2 ** 32;

/**
 * Turns the plan the engine publishes today, which replaces the whole draw list, into changes. It goes away when the
 * engine sends changes itself, so nothing is added to it.
 */
export class PlanChanges {
  #draws = new Map<number, DrawRecord>();
  #transforms: PlanCandidate['transforms'] | undefined;

  /** Forgets what was sent, before a full publication. */
  reset(): void {
    this.#draws = new Map();
    this.#transforms = undefined;
  }

  read(candidate: PlanCandidate): GlyphChanges {
    const { plan, checkpoint: full } = candidate;
    const { transforms } = candidate;
    const newTransforms = full || transforms !== this.#transforms;
    this.#transforms = transforms;
    const drops = readDrops(plan);
    return {
      full,
      resources: readResources(candidate),
      buffers: rows(plan, 'buffers', (at) => readBuffer(plan, at)),
      writes: readWrites(plan),
      transforms: newTransforms
        ? transforms.map(({ transformIndex, instanceIds, binding }) => ({
            index: transformIndex,
            paragraphs: instanceIds ?? [],
            binding,
          }))
        : undefined,
      ...this.#readDraws(candidate),
      ...drops,
    };
  }

  #readDraws(candidate: PlanCandidate): Pick<GlyphChanges, 'draws' | 'droppedDraws' | 'order'> {
    const { plan, checkpoint: full } = candidate;
    // A plan that names no binding at all keeps its draws. One that drops the last draw names what it retires.
    const named = (['draws', 'buffers', 'resources', 'retirements'] as const).some(
      (name) => plan.table(name).count !== 0,
    );
    if (candidate.retainedHostTopology || (!full && !named)) return { draws: [], droppedDraws: [], order: undefined };
    const previous = this.#draws;
    const next = readDrawRecords(plan);
    this.#draws = next;
    const draws: DrawChange[] = [];
    let added = false;
    for (const [id, record] of next) {
      const before = previous.get(id);
      added ||= before === undefined;
      if (before !== undefined && sameDraw(before, record)) continue;
      const { materialId, ...change } = record;
      draws.push({ ...change, material: materialId === 0 ? undefined : candidate.resolveMaterial(materialId) });
    }
    const kept = [...previous.keys()].filter((id) => next.has(id));
    const order = [...next.keys()];
    const moved = added || kept.some((id, index) => id !== order[index]);
    return {
      draws,
      droppedDraws: [...previous.keys()].filter((id) => !next.has(id)),
      order: moved ? order : undefined,
    };
  }
}

interface DrawRecord extends Omit<DrawChange, 'material'> {
  readonly materialId: number;
}

function rows<Row>(plan: RenderPlanReader, name: RenderPlanTableName, read: (at: number) => Row): Row[] {
  const table = plan.table(name);
  return Array.from({ length: table.count }, (_, index) => read(plan.record(table, index)));
}

function readResources({ plan, acquirePayload }: PlanCandidate): ResourceChange[] {
  return rows(plan, 'resources', (at) => {
    const reference = plan.u32(at + resourceLayout.referenceId);
    return {
      id: plan.u32(at + resourceLayout.id),
      generation: plan.u32(at + resourceLayout.generation),
      acquire: () => acquirePayload(reference as Parameters<typeof acquirePayload>[0]),
    };
  });
}

function readBuffer(plan: RenderPlanReader, at: number): BufferChange {
  const lane = plan.u16(at + bufferLayout.codecBufferId);
  const scalar = plan.u8(at + bufferLayout.scalarType);
  return {
    id: plan.u32(at + bufferLayout.id),
    generation: plan.u32(at + bufferLayout.generation),
    programId: plan.u32(at + bufferLayout.programId),
    lane: lane === internalBufferBindings.placement ? 'placement' : (lane as CodecBufferId),
    scalarType: scalar === scalarTypes.f32 ? 'f32' : scalar === scalarTypes.u32 ? 'u32' : 'u16',
    vectorWidth: plan.u8(at + bufferLayout.vectorWidth),
    capacityRecords: plan.u32(at + bufferLayout.capacityRecords),
    byteLength: plan.u32(at + bufferLayout.byteLength),
  };
}

/** The engine sends no patch but allocations, which the buffer records repeat, and writes. */
function readWrites(plan: RenderPlanReader): WriteChange[] {
  const writes: WriteChange[] = [];
  const table = plan.table('patches');
  for (let index = 0; index < table.count; index += 1) {
    const at = plan.record(table, index);
    if (plan.u16(at + patchLayout.opcode) !== patchOpcodes.write) continue;
    writes.push({
      buffer: plan.u32(at + patchLayout.bufferId),
      byteOffset: plan.u32(at + patchLayout.destinationOffset),
      bytes: plan.bytes(plan.u32(at + patchLayout.payloadOffset), plan.u32(at + patchLayout.byteLength)),
    });
  }
  return writes;
}

function readDrops(plan: RenderPlanReader): Pick<GlyphChanges, 'droppedBuffers' | 'droppedResources'> {
  const dropped = rows(plan, 'retirements', (at) => ({
    kind: plan.u16(at + retirementLayout.kind),
    id: plan.u32(at + retirementLayout.id),
    generation: plan.u32(at + retirementLayout.generation),
  }));
  return {
    droppedBuffers: dropped.filter(({ kind }) => kind === retirementKinds.buffer),
    droppedResources: dropped.filter(({ kind }) => kind === retirementKinds.resource),
  };
}

/** Each stretch of consecutive rows a draw paints, in paint order. */
function readDrawRecords(plan: RenderPlanReader): Map<number, DrawRecord> {
  const records = new Map<number, DrawRecord>();
  const buffers = plan.table('buffers');
  const primitives = plan.table('primitives');
  const draws = plan.table('draws');
  for (let index = 0; index < draws.count; index += 1) {
    const at = plan.record(draws, index);
    const bufferStart = plan.u32(at + drawLayout.bufferStart);
    const common = {
      programId: plan.u32(at + drawLayout.programId),
      variant: plan.u16(at + drawLayout.programVariant),
      buffers: Array.from({ length: plan.u32(at + drawLayout.bufferCount) }, (_, lane) =>
        plan.u32(plan.record(buffers, bufferStart + lane) + bufferLayout.id),
      ),
      materialId: plan.u32(at + drawLayout.materialId),
      paragraph: plan.u32(at + drawLayout.transformId),
      depth: plan.u32(at + drawLayout.depthKey),
    };
    const primitiveStart = plan.u32(at + drawLayout.primitiveStart);
    const primitiveEnd = primitiveStart + plan.u32(at + drawLayout.primitiveCount);
    let run: { resource: number; start: number; count: number } | undefined;
    const close = (): void => {
      if (run === undefined) return;
      let id = plan.u32(at + drawLayout.id);
      while (records.has(id)) id += NEXT_WITH_SAME_ID;
      records.set(id, { id, ...common, ...run });
    };
    for (let primitive = primitiveStart; primitive < primitiveEnd; primitive += 1) {
      const row = plan.record(primitives, primitive);
      const resource = plan.u32(row + primitiveLayout.resourceId);
      const start = plan.u32(row + primitiveLayout.recordIndex);
      const count = plan.u16(row + primitiveLayout.recordCount);
      if (count === 0) continue;
      if (run?.resource === resource && run.start + run.count === start) run.count += count;
      else {
        close();
        run = { resource, start, count };
      }
    }
    close();
  }
  return records;
}

function sameDraw(left: DrawRecord, right: DrawRecord): boolean {
  return (
    left.programId === right.programId &&
    left.variant === right.variant &&
    left.resource === right.resource &&
    left.buffers[0] === right.buffers[0] &&
    left.materialId === right.materialId &&
    left.paragraph === right.paragraph &&
    left.depth === right.depth &&
    left.start === right.start &&
    left.count === right.count
  );
}
