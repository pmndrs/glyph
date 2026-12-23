import type { CodecBufferId, CodecDescriptor, CodecProgram } from '../config/codec.js';
import type { GlyphBufferInput, GlyphDevice, GlyphDrawBuffers, GlyphDrawInput, GlyphOwned } from '../config/glyph.js';
import type { HandleMaterialBinding, HandleTransformBinding } from './handle-state.js';
import type { PortablePayloadLease } from './render-planner.js';

/** A resource a draw needs that the renderer may not hold yet. */
export interface ResourceChange {
  readonly id: number;
  readonly generation: number;
  acquire(): PortablePayloadLease;
}
export interface BufferChange extends Omit<GlyphBufferInput, 'program' | 'declaration'> {
  readonly id: number;
  readonly generation: number;
  readonly programId: number;
  /** The program's lane, or the root's placement table. */
  readonly lane: CodecBufferId | 'placement';
}
export interface WriteChange {
  readonly buffer: number;
  readonly byteOffset: number;
  /** Borrowed from the engine for the length of the call. */
  readonly bytes: Uint8Array;
}
export interface TransformChange {
  readonly index: number;
  readonly paragraphs: readonly number[];
  readonly binding: HandleTransformBinding;
}
export interface DrawChange {
  readonly id: number;
  readonly programId: number;
  readonly variant: number;
  /** Zero for a draw without a resource, such as a decoration. */
  readonly resource: number;
  readonly buffers: readonly number[];
  readonly material: HandleMaterialBinding | undefined;
  /** The paragraph whose transform moves the whole draw; zero when its rows name their transforms. */
  readonly paragraph: number;
  readonly depth: number;
  readonly start: number;
  readonly count: number;
}
/** What one publication changes, in the engine's numbers. */
export interface GlyphChanges {
  /** Whether it names everything the root draws. What it does not name is dropped then. */
  readonly full: boolean;
  readonly resources: readonly ResourceChange[];
  readonly buffers: readonly BufferChange[];
  readonly writes: readonly WriteChange[];
  /** Every transform of the root, when one was added, changed or dropped. */
  readonly transforms: readonly TransformChange[] | undefined;
  /** Draws added or changed. */
  readonly draws: readonly DrawChange[];
  readonly droppedDraws: readonly number[];
  /** Every live draw in paint order, when one was added or draws moved. */
  readonly order: readonly number[] | undefined;
  readonly droppedBuffers: readonly Readonly<{ id: number; generation: number }>[];
  readonly droppedResources: readonly Readonly<{ id: number; generation: number }>[];
}

export interface DeviceRootOptions<
  Boundary,
  Resource extends GlyphOwned,
  Buffer extends GlyphOwned,
  Draw extends GlyphOwned,
  Material,
  Transform,
> {
  readonly device: GlyphDevice<Boundary, Resource, Buffer, Draw, Material, Transform>;
  readonly boundary: Boundary;
  readonly descriptor: CodecDescriptor;
  readonly materialInput: (binding: HandleMaterialBinding) => Material;
  readonly transformInput: (binding: HandleTransformBinding) => Transform;
}

interface HeldResource<Resource> {
  readonly generation: number;
  readonly value: Resource;
  readonly payload: PortablePayloadLease;
}
interface HeldBuffer<Buffer> {
  readonly change: BufferChange;
  readonly value: Buffer;
}
interface HeldDraw<Resource, Buffer, Draw, Material, Transform> {
  readonly change: DrawChange;
  readonly input: GlyphDrawInput<Resource, Buffer, Material, Transform>;
  readonly value: Draw;
}

/**
 * What the device parts of one root made, which is all core keeps of a renderer. Changes are applied in place. If a part
 * throws, everything is released, the root is empty, and it needs a full publication next.
 */
export class DeviceRoot<
  Boundary,
  Resource extends GlyphOwned,
  Buffer extends GlyphOwned,
  Draw extends GlyphOwned,
  Material,
  Transform,
> {
  readonly #options: DeviceRootOptions<Boundary, Resource, Buffer, Draw, Material, Transform>;
  readonly #programs: ReadonlyMap<number, CodecProgram>;
  readonly #resources = new Map<number, HeldResource<Resource>>();
  readonly #buffers = new Map<number, HeldBuffer<Buffer>>();
  /** The buffers of each program's rows by their first id, one object for every draw over them. */
  readonly #sets = new Map<number, GlyphDrawBuffers<Buffer>>();
  readonly #draws = new Map<number, HeldDraw<Resource, Buffer, Draw, Material, Transform>>();
  readonly #transforms = new Map<number, Transform>();
  #transformOfParagraph: ReadonlyMap<number, Transform> = new Map();
  #placements: Buffer | undefined;
  #order: readonly number[] = [];
  /** Values that were replaced or dropped and are released once nothing draws from them. */
  #oldDraws: GlyphOwned[] = [];
  #oldStorage: GlyphOwned[] = [];

  constructor(options: DeviceRootOptions<Boundary, Resource, Buffer, Draw, Material, Transform>) {
    this.#options = options;
    this.#programs = new Map(options.descriptor.programs.map((program) => [program.programId as number, program]));
  }

  apply(changes: GlyphChanges): void {
    try {
      this.#apply(changes);
    } catch (error) {
      // The part's error is the cause; one from releasing what is left would hide it.
      this.#release();
      throw error;
    }
  }

  /** Places the named transforms again, or all of them. */
  syncTransforms(transforms?: Iterable<Transform>): void {
    const { device, boundary } = this.#options;
    if (device.transform === undefined) return;
    const named = transforms === undefined ? undefined : new Set(transforms);
    for (const [index, transform] of this.#transforms) {
      if (named === undefined || named.has(transform)) device.transform(boundary, transform, index);
    }
  }

  /** Releases everything the parts made, each value once, and throws the first error of a release. */
  dispose(): void {
    const failure = this.#release();
    if (failure !== undefined) throw failure.error;
  }

  #apply(changes: GlyphChanges): void {
    const { device, boundary } = this.#options;
    const storageChanged = this.#applyStorage(changes);
    for (const { buffer, byteOffset, bytes } of changes.writes) {
      device.write(boundary, this.#buffers.get(buffer)!.value, byteOffset, bytes);
    }
    const transformsChanged = changes.transforms !== undefined && this.#applyTransforms(changes.transforms);
    const drawsChanged = this.#applyDraws(changes, storageChanged);
    const released = this.#releaseOld();
    if (released !== undefined) throw released.error;
    if (storageChanged || transformsChanged || drawsChanged || changes.writes.length !== 0) device.finish?.(boundary);
  }

  /** Whether any resource or buffer was made or dropped. New ones are made before old ones are dropped. */
  #applyStorage({ full, resources, buffers, droppedResources, droppedBuffers }: GlyphChanges): boolean {
    let changed = false;
    for (const resource of resources) changed = this.#holdResource(resource) || changed;
    for (const buffer of buffers) changed = this.#holdBuffer(buffer, full) || changed;
    const goneResources: Readonly<{ id: number }>[] = droppedResources.filter(
      (gone) => this.#resources.get(gone.id)?.generation === gone.generation,
    );
    const goneBuffers: Readonly<{ id: number }>[] = droppedBuffers.filter(
      (gone) => this.#buffers.get(gone.id)?.change.generation === gone.generation,
    );
    if (full) {
      goneResources.push(...unnamed(this.#resources, resources));
      goneBuffers.push(...unnamed(this.#buffers, buffers));
    }
    for (const { id } of goneResources) changed = this.#dropResource(id) || changed;
    for (const { id } of goneBuffers) changed = this.#dropBuffer(id) || changed;
    return changed;
  }

  #holdResource({ id, generation, acquire }: ResourceChange): boolean {
    if (this.#resources.get(id)?.generation === generation) return false;
    const { device, boundary } = this.#options;
    const payload = acquire();
    let value: Resource;
    try {
      value = device.resource(boundary, {
        format: payload.techniqueId,
        resourceName: payload.resourceName,
        payload: payload.payload,
        resources: new Map(payload.resources.map((entry) => [entry.resourceName, entry.payload])),
      });
    } catch (error) {
      payload.dispose();
      throw error;
    }
    this.#dropResource(id);
    this.#resources.set(id, { generation, value, payload });
    return true;
  }

  #holdBuffer(change: BufferChange, full: boolean): boolean {
    const held = this.#buffers.get(change.id);
    if (held !== undefined && sameBuffer(held.change, change, full)) {
      this.#buffers.set(change.id, { change, value: held.value });
      return false;
    }
    const { device, boundary } = this.#options;
    const program = this.#programs.get(change.programId);
    const value = device.buffer(boundary, {
      program,
      declaration:
        change.lane === 'placement'
          ? { kind: 'placement' }
          : { kind: 'codec', value: program!.buffers.find(({ id }) => id === change.lane)! },
      scalarType: change.scalarType,
      vectorWidth: change.vectorWidth,
      capacityRecords: change.capacityRecords,
      byteLength: change.byteLength,
    });
    this.#dropBuffer(change.id);
    this.#buffers.set(change.id, { change, value });
    if (change.lane === 'placement') {
      this.#placements = value;
      this.#sets.clear();
    }
    return true;
  }

  #dropResource(id: number): boolean {
    const held = this.#resources.get(id);
    if (held === undefined) return false;
    this.#resources.delete(id);
    this.#oldStorage.push(held.value, held.payload);
    return true;
  }

  #dropBuffer(id: number): boolean {
    const held = this.#buffers.get(id);
    if (held === undefined) return false;
    this.#buffers.delete(id);
    if (this.#placements === held.value) this.#placements = undefined;
    // The next draw over these buffers makes another set, which tells its draws that they changed.
    for (const [first, { lanes, placements }] of this.#sets) {
      if (placements === held.value || [...lanes.values()].includes(held.value)) this.#sets.delete(first);
    }
    this.#oldStorage.push(held.value);
    return true;
  }

  #applyTransforms(transforms: readonly TransformChange[]): boolean {
    const { device, boundary, transformInput } = this.#options;
    const next = new Map<number, Transform>();
    const paragraphs = new Map<number, Transform>();
    for (const { index, binding, paragraphs: ids } of transforms) {
      const transform = transformInput(binding);
      next.set(index, transform);
      for (const id of ids) paragraphs.set(id, transform);
    }
    this.#transformOfParagraph = paragraphs;
    let changed = false;
    for (const [index, transform] of this.#transforms) {
      if (next.get(index) === transform) continue;
      changed = true;
      this.#transforms.delete(index);
      device.transform?.(boundary, transform, undefined);
    }
    for (const [index, transform] of next) {
      if (this.#transforms.has(index)) continue;
      changed = true;
      this.#transforms.set(index, transform);
      device.transform?.(boundary, transform, index);
    }
    return changed;
  }

  #applyDraws(changes: GlyphChanges, storageChanged: boolean): boolean {
    for (const id of changes.droppedDraws) {
      const held = this.#draws.get(id);
      if (held === undefined) continue;
      this.#draws.delete(id);
      this.#oldDraws.push(held.value);
    }
    for (const draw of changes.draws) this.#draw(draw);
    let changed = changes.draws.length !== 0 || changes.droppedDraws.length !== 0;
    if (storageChanged || changes.transforms !== undefined) {
      for (const held of this.#draws.values()) {
        if (this.#current(held)) continue;
        changed = true;
        this.#draw(held.change);
      }
    }
    if (!changed && changes.order === undefined) return false;
    this.#order = changes.order ?? this.#order.filter((id) => this.#draws.has(id));
    this.#options.device.order(
      this.#options.boundary,
      this.#order.map((id) => this.#draws.get(id)!.value),
    );
    return true;
  }

  /** Whether what the draw was given is still what it draws from. */
  #current({ change, input }: HeldDraw<Resource, Buffer, Draw, Material, Transform>): boolean {
    return (
      input.resource === this.#resources.get(change.resource)?.value &&
      input.buffers === this.#set(change.buffers) &&
      input.transform === this.#transformOfParagraph.get(change.paragraph)
    );
  }

  #draw(change: DrawChange): void {
    const { device, boundary, materialInput } = this.#options;
    const input: GlyphDrawInput<Resource, Buffer, Material, Transform> = {
      program: this.#programs.get(change.programId)!,
      variant: change.variant,
      resource: this.#resources.get(change.resource)?.value,
      buffers: this.#set(change.buffers),
      material: change.material === undefined ? undefined : materialInput(change.material),
      transform: this.#transformOfParagraph.get(change.paragraph),
      depth: change.depth,
      start: change.start,
      count: change.count,
    };
    const value = device.draw(boundary, input);
    const previous = this.#draws.get(change.id);
    if (previous !== undefined) this.#oldDraws.push(previous.value);
    this.#draws.set(change.id, { change, input, value });
  }

  #set(ids: readonly number[]): GlyphDrawBuffers<Buffer> {
    let set = this.#sets.get(ids[0]!);
    if (set === undefined) {
      const lanes = new Map<CodecBufferId, Buffer>();
      for (const id of ids) {
        const { change, value } = this.#buffers.get(id)!;
        lanes.set(change.lane as CodecBufferId, value);
      }
      set = { lanes, placements: this.#placements };
      this.#sets.set(ids[0]!, set);
    }
    return set;
  }

  #releaseOld(): Readonly<{ error: unknown }> | undefined {
    if (this.#oldDraws.length === 0 && this.#oldStorage.length === 0) return undefined;
    const values = [...this.#oldDraws, ...this.#oldStorage];
    this.#oldDraws = [];
    this.#oldStorage = [];
    return disposeEach(values);
  }

  #release(): Readonly<{ error: unknown }> | undefined {
    const { device, boundary } = this.#options;
    const draws = [...this.#oldDraws, ...Array.from(this.#draws.values(), ({ value }) => value)];
    const storage = [
      ...this.#oldStorage,
      ...Array.from(this.#buffers.values(), ({ value }) => value),
      ...Array.from(this.#resources.values(), ({ value, payload }) => [value, payload]).flat(),
    ];
    const transforms = [...this.#transforms.values()];
    const ordered = this.#order.length !== 0;
    this.#oldDraws = [];
    this.#oldStorage = [];
    this.#draws.clear();
    this.#buffers.clear();
    this.#sets.clear();
    this.#resources.clear();
    this.#transforms.clear();
    this.#transformOfParagraph = new Map();
    this.#placements = undefined;
    this.#order = [];
    return disposeEach([
      ...(ordered ? [{ dispose: () => device.order(boundary, []) }] : []),
      ...draws,
      ...transforms.map((transform) => ({ dispose: () => device.transform?.(boundary, transform, undefined) })),
      ...storage,
    ]);
  }
}

/** A full publication may give a buffer another generation though the one held still fits it. */
function sameBuffer(held: BufferChange, next: BufferChange, full: boolean): boolean {
  return (
    (full || held.generation === next.generation) &&
    held.programId === next.programId &&
    held.lane === next.lane &&
    held.scalarType === next.scalarType &&
    held.vectorWidth === next.vectorWidth &&
    held.capacityRecords === next.capacityRecords &&
    held.byteLength === next.byteLength
  );
}

/** What is held although a full publication does not name it. */
function unnamed(
  held: ReadonlyMap<number, unknown>,
  named: readonly Readonly<{ id: number }>[],
): Readonly<{ id: number }>[] {
  const ids = new Set(named.map(({ id }) => id));
  return Array.from(held.keys(), (id) => ({ id })).filter(({ id }) => !ids.has(id));
}

/** Disposes every value although some throw, and returns the first error. */
function disposeEach(values: readonly GlyphOwned[]): Readonly<{ error: unknown }> | undefined {
  let failure: Readonly<{ error: unknown }> | undefined;
  for (const value of values) {
    try {
      value.dispose();
    } catch (error) {
      failure ??= { error };
    }
  }
  return failure;
}
