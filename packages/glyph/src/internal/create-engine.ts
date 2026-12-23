import type { PortablePayloadLease } from './render-planner.js';
import type { HandleMaterialBinding, HandleTransformBinding } from './handle-state.js';
import type {
  GlyphBindingSet,
  CommandBufferView,
  DisplayListInstanceSpan,
  GlyphInstanceSpanBindingInput,
  GlyphSchema,
  ResolveContext,
  Retirement,
  ResourceLease,
} from '../config/legacy-glyph.js';
import type { CodecBuffer, CodecDescriptor, CodecProgram } from '../config/codec.js';
import { bindPatch, bindRetirement } from './bind-command-buffer.js';
import {
  mapBorrowedSequence,
  TypedCommandTreeMapper,
  type BorrowedTypedCommandTree,
  type TypedInstanceSpan,
} from './typed-command-tree.js';
import type { TypedBuffer, TypedMaterial, TypedProgram, TypedResource } from './typed-command-identity.js';

/** Package-owned retained projector used by one root publication transaction. */
export interface GlyphDisplayListProjector<Bindings extends GlyphBindingSet> {
  source(candidate: import('./render-planner.js').PlanCandidate, signal: AbortSignal): BorrowedTypedCommandTree;
  project(source: BorrowedTypedCommandTree): CommandBufferView<Bindings>;
  settle(source: BorrowedTypedCommandTree, update: CommandBufferView<Bindings> | undefined, accepted: boolean): void;
  dispose(): void;
}

interface RetainedResource<Resource extends object> {
  readonly generation: number;
  readonly value: Resource;
  readonly payload: PortablePayloadLease;
  readonly lease: ResourceLease<Resource>;
}

interface RetainedBuffer<Buffer extends object> {
  readonly generation: number;
  readonly programId: number;
  readonly bindingId: number | 'placement';
  readonly scalarType: 'f32' | 'u32' | 'u16';
  readonly vectorWidth: number;
  readonly capacityRecords: number;
  readonly byteLength: number;
  readonly value: Buffer;
}

interface ProjectedState<Bindings extends GlyphBindingSet> {
  readonly resources: Map<number, RetainedResource<Bindings['resource']>>;
  readonly buffers: Map<number, RetainedBuffer<Bindings['buffer']>>;
  readonly fresh: ReadonlySet<RetainedResource<Bindings['resource']>>;
}

/** Inputs for the renderer-neutral command binding engine used by one publication root. */
export interface CreateEngineOptions<Bindings extends GlyphBindingSet, Boundary> {
  readonly config: Readonly<{
    schema: GlyphSchema<Bindings, Boundary>;
    resolve(context: ResolveContext<Bindings['resource']>): ResourceLease<Bindings['resource']>;
  }>;
  readonly codec: Readonly<{ descriptor: CodecDescriptor }>;
  readonly boundary: Boundary;
  /** Core-owned association from an opaque plan identity to the adapter-authored value. */
  readonly materialInput: (binding: HandleMaterialBinding) => Bindings['materialInput'];
  /** Core-owned association from an opaque plan identity to the adapter-authored value. */
  readonly transformInput: (binding: HandleTransformBinding) => Bindings['transformInput'];
}

/** Creates the retained mapper/binder for one publication root. Integrations provide only their config schema; plan access, resource transactions, and identity settlement stay here. */
export function createEngine<Bindings extends GlyphBindingSet, Boundary>(
  options: CreateEngineOptions<Bindings, Boundary>,
): GlyphDisplayListProjector<Bindings> {
  return new CommandBindingEngine(options);
}

class CommandBindingEngine<Bindings extends GlyphBindingSet, Boundary> implements GlyphDisplayListProjector<Bindings> {
  readonly #config: CreateEngineOptions<Bindings, Boundary>['config'];
  readonly #boundary: Boundary;
  readonly #materialInput: CreateEngineOptions<Bindings, Boundary>['materialInput'];
  readonly #transformInput: CreateEngineOptions<Bindings, Boundary>['transformInput'];
  readonly #mapper = new TypedCommandTreeMapper();
  readonly #programsById: ReadonlyMap<number, CodecProgram>;
  readonly #programs = new WeakMap<object, Bindings['program']>();
  readonly #materials = new WeakMap<object, Bindings['material']>();
  readonly #transforms = new WeakMap<object, Bindings['transform']>();
  readonly #projected = new WeakMap<BorrowedTypedCommandTree, CommandBufferView<Bindings>>();
  readonly #states = new WeakMap<CommandBufferView<Bindings>, ProjectedState<Bindings>>();
  #resourcesById = new Map<number, RetainedResource<Bindings['resource']>>();
  #buffersById = new Map<number, RetainedBuffer<Bindings['buffer']>>();
  #disposed = false;

  constructor(options: CreateEngineOptions<Bindings, Boundary>) {
    this.#config = options.config;
    this.#boundary = options.boundary;
    this.#materialInput = options.materialInput;
    this.#transformInput = options.transformInput;
    this.#programsById = new Map(
      options.codec.descriptor.programs.map((program) => [program.programId as number, program]),
    );
  }

  source(candidate: Parameters<GlyphDisplayListProjector<Bindings>['source']>[0], signal: AbortSignal) {
    this.#assertActive();
    return this.#mapper.source(candidate, signal);
  }

  project(source: BorrowedTypedCommandTree): CommandBufferView<Bindings> {
    this.#assertActive();
    if (this.#projected.has(source)) throw new TypeError('a command tree may be projected only once');
    const candidate = this.#mapper.candidate(source);
    const signal = this.#mapper.signal(source);
    signal.throwIfAborted();
    const previousResources = this.#resourcesById;
    const previousBuffers = this.#buffersById;
    const changesBindings =
      source.updates.resources.length !== 0 ||
      source.updates.buffers.length !== 0 ||
      source.updates.retirements.length !== 0;
    const resources = changesBindings ? new Map(previousResources) : previousResources;
    const buffers = changesBindings ? new Map(previousBuffers) : previousBuffers;
    const fresh = new Set<RetainedResource<Bindings['resource']>>();
    const resourceValues = new WeakMap<object, Bindings['resource']>();
    const bufferValues = new Map<number, Map<number, RetainedBuffer<Bindings['buffer']>>>();

    try {
      const boundResources = Array.from(source.updates.resources, (command) => {
        const record = this.#mapper.resourceIdentity(command.resource);
        let retained = resources.get(record.id);
        if (retained?.generation !== record.generation) {
          const payload = candidate.acquirePayload(
            record.referenceId as Parameters<typeof candidate.acquirePayload>[0],
          );
          let lease: ResourceLease<Bindings['resource']> | undefined;
          try {
            const companions = new Map(payload.resources.map((entry) => [entry.resourceName, entry.payload]));
            lease = this.#config.resolve({
              format: payload.techniqueId,
              resourceKind: String(record.resourceKind),
              resourceName: payload.resourceName,
              payload: payload.payload,
              resources: companions,
              previous: retained?.value,
              signal,
            });
            retained = { generation: record.generation, value: lease.value, payload, lease };
            resources.set(record.id, retained);
            fresh.add(retained);
          } catch (error) {
            lease?.dispose();
            payload.dispose();
            throw error;
          }
        }
        if (retained === undefined) throw new Error('resource binding was not retained');
        resourceValues.set(command.resource, retained.value);
        return Object.freeze({ kind: command.kind, resource: retained.value });
      });

      const boundRetirements: Retirement<Bindings['resource'], Bindings['buffer']>[] = [];
      const boundBuffers = Array.from(source.updates.buffers, (command) => {
        const record = this.#mapper.bufferIdentity(command.buffer);
        const program = command.program === undefined ? undefined : this.#program(command.program);
        let retained = buffers.get(record.id);
        const compatible =
          retained !== undefined &&
          retained.programId === record.programId &&
          retained.bindingId === record.bindingId &&
          retained.scalarType === command.scalarType &&
          retained.vectorWidth === command.vectorWidth &&
          retained.capacityRecords === command.capacityRecords &&
          retained.byteLength === command.byteLength;
        if (candidate.checkpoint || retained?.generation !== record.generation || !compatible) {
          // Rust adoption can precede renderer acceptance. Retire the accepted generation even
          // when a retry checkpoint no longer names it in the engine's retirement commands,
          // but only when the accepted binding cannot satisfy the requested schema and capacity.
          const accepted = previousBuffers.get(record.id);
          if (compatible && retained !== undefined) {
            retained = { ...retained, generation: record.generation };
          } else {
            const declaration = this.#bufferDeclaration(record.programId, record.bindingId);
            const value = this.#config.schema.buffer(this.#boundary, { program, declaration });
            retained = {
              generation: record.generation,
              programId: record.programId,
              bindingId: record.bindingId,
              scalarType: command.scalarType,
              vectorWidth: command.vectorWidth,
              capacityRecords: command.capacityRecords,
              byteLength: command.byteLength,
              value,
            };
            if (
              accepted !== undefined &&
              !boundRetirements.some(
                (retirement) => retirement.kind === 'buffer' && retirement.buffer === accepted.value,
              )
            ) {
              boundRetirements.push(Object.freeze({ kind: 'buffer', buffer: accepted.value }));
            }
          }
          buffers.set(record.id, retained);
        }
        let generations = bufferValues.get(record.id);
        if (generations === undefined) {
          generations = new Map();
          bufferValues.set(record.id, generations);
        }
        generations.set(record.generation, retained);
        return Object.freeze({
          kind: command.kind,
          buffer: retained.value,
          program,
          scalarType: command.scalarType,
          vectorWidth: command.vectorWidth,
          capacityRecords: command.capacityRecords,
          byteLength: command.byteLength,
        });
      });

      const boundPatches = mapBorrowedSequence(source.updates.patches, (patch) =>
        bindPatch(patch, (identity) =>
          this.#buffer(identity, buffers, bufferValues, previousBuffers, `patch ${patch.kind}`),
        ),
      );

      for (const retirement of source.updates.retirements) {
        const bound = bindRetirement(retirement, {
          resource: (resource) => {
            const identity = this.#mapper.resourceIdentity(resource);
            const retired = previousResources.get(identity.id);
            if (retired === undefined || retired.generation !== identity.generation) return undefined;
            if (resources.get(identity.id)?.generation === identity.generation) resources.delete(identity.id);
            return retired.value;
          },
          buffer: (buffer) => {
            const identity = this.#mapper.bufferIdentity(buffer);
            const retired = previousBuffers.get(identity.id);
            if (retired === undefined || retired.generation !== identity.generation) return undefined;
            const current = buffers.get(identity.id);
            // A compatible rebind in this candidate keeps the retired generation's value under a
            // newer generation; that value stays live. Any other retirement releases it.
            if (
              current !== undefined &&
              current.generation !== identity.generation &&
              current.value === retired.value
            ) {
              return undefined;
            }
            if (current?.generation === identity.generation) buffers.delete(identity.id);
            return retired.value;
          },
        });
        if (bound === undefined) continue;
        if (
          bound.kind === 'buffer' &&
          boundRetirements.some(
            (acceptedRetirement) => acceptedRetirement.kind === 'buffer' && acceptedRetirement.buffer === bound.buffer,
          )
        ) {
          continue;
        }
        boundRetirements.push(bound);
      }

      const bindSpan = (span: TypedInstanceSpan) => {
        const details = this.#mapper.instanceSpanBindingDescriptor(source, span.identity);
        const input: GlyphInstanceSpanBindingInput<Bindings['resource'], Bindings['buffer'], Bindings['program']> =
          Object.freeze({
            identity: span.identity,
            kind: span.kind,
            program: this.#program(details.program),
            programVariant: details.programVariant,
            resource:
              details.resource === undefined ? undefined : this.#resource(details.resource, resources, resourceValues),
            buffer:
              details.buffer === undefined
                ? undefined
                : this.#buffer(details.buffer, buffers, bufferValues, previousBuffers, 'instance span'),
            recordIndex: span.recordIndex,
            recordCount: span.recordCount,
            logicalOrder: span.logicalOrder,
            clip: details.clip,
            semantic: details.semantic,
            inlineStart: details.inlineStart,
            blockStart: details.blockStart,
            inlineExtent: details.inlineExtent,
            blockExtent: details.blockExtent,
          });
        return Object.freeze({
          value: this.#config.schema.instanceSpan(this.#boundary, input),
          kind: span.kind,
          recordIndex: span.recordIndex,
          recordCount: span.recordCount,
          logicalOrder: span.logicalOrder,
        }) satisfies DisplayListInstanceSpan<Bindings['instanceSpan']>;
      };

      const certification = this.#config.schema.preservesHostTopology;
      const preservesHostTopology =
        certification === true ||
        (certification !== undefined &&
          certification !== false &&
          certification.batch === this.#config.schema.batch &&
          certification.instance === this.#config.schema.instance &&
          certification.instanceSpan === this.#config.schema.instanceSpan);

      const group =
        source.group.kind === 'unchanged'
          ? Object.freeze({ kind: 'unchanged' as const })
          : Object.freeze({
              kind: 'replace' as const,
              ...(source.group.retainedTopology === true && preservesHostTopology
                ? { retainedTopology: true as const }
                : {}),
              value: Object.freeze({
                transforms: mapBorrowedSequence(this.#mapper.transformBindings(source), ({ binding, transformIndex }) =>
                  Object.freeze({ value: this.#transform(binding, transformIndex), recordIndex: transformIndex }),
                ),
                children: mapBorrowedSequence(source.group.value.children, (child) => {
                  const details = this.#mapper.drawBindingDescriptor(source, child.identity);
                  const common = {
                    program: this.#program(details.program),
                    programVariant: details.programVariant,
                    material: this.#material(details.material),
                    buffers: mapBorrowedSequence(details.buffers, (buffer) =>
                      this.#buffer(buffer, buffers, bufferValues, previousBuffers, 'draw binding'),
                    ),
                    resources: mapBorrowedSequence(details.resources, (resource) =>
                      this.#resource(resource, resources, resourceValues),
                    ),
                    flags: details.flags,
                    clip: details.clip,
                    depthKey: details.depthKey,
                    order: details.order,
                  };
                  if (child.kind === 'batch') {
                    const instances = mapBorrowedSequence(child.instances, bindSpan);
                    return Object.freeze({
                      kind: child.kind,
                      value: this.#config.schema.batch(this.#boundary, {
                        identity: child.identity,
                        instances,
                        ...common,
                      }),
                      instances,
                    });
                  }
                  const transform =
                    child.transform === undefined
                      ? undefined
                      : this.#transform(
                          this.#mapper.transformBinding(child.transform),
                          this.#mapper.transformIndex(child.transform),
                        );
                  const instance = bindSpan(this.#mapper.rootInstanceSpan(source, child.identity));
                  return Object.freeze({
                    kind: child.kind,
                    value: this.#config.schema.instance(this.#boundary, {
                      identity: child.identity,
                      transform,
                      instance,
                      ...common,
                    }),
                    transform,
                  });
                }),
              }),
            });

      const frame = Object.freeze({
        delivery: 'borrowed-command-buffer' as const,
        engineRevision: source.engineRevision,
        revision: source.revision,
        publicationGeneration: source.publicationGeneration,
        checkpoint: source.checkpoint,
        updates: Object.freeze({
          resources: Object.freeze(boundResources),
          buffers: Object.freeze(boundBuffers),
          patches: boundPatches,
          retirements: Object.freeze(boundRetirements),
        }),
        displayList: group,
      });
      this.#projected.set(source, frame);
      this.#states.set(frame, { resources, buffers, fresh });
      return frame;
    } catch (error) {
      for (const retained of fresh) this.#disposeResource(retained);
      throw error;
    }
  }

  settle(source: BorrowedTypedCommandTree, frame: CommandBufferView<Bindings> | undefined, accepted: boolean): void {
    const projected = this.#projected.get(source);
    this.#projected.delete(source);
    let state: ProjectedState<Bindings> | undefined;
    try {
      if (projected === undefined) throw new TypeError('cannot settle an unprojected command tree');
      state = this.#states.get(projected);
      this.#states.delete(projected);
      if (state === undefined || frame !== projected)
        throw new TypeError('cannot settle a foreign command buffer view');
      if (!accepted) return;
      if (state.resources === this.#resourcesById && state.fresh.size === 0) {
        this.#buffersById = state.buffers;
        return;
      }
      const retained = new Set(state.resources.values());
      const candidates = new Set([...this.#resourcesById.values(), ...state.fresh]);
      for (const resource of candidates) {
        if (!retained.has(resource)) this.#disposeResource(resource);
      }
      this.#resourcesById = state.resources;
      this.#buffersById = state.buffers;
    } finally {
      if (!accepted && state !== undefined) for (const resource of state.fresh) this.#disposeResource(resource);
      this.#mapper.settle(source, accepted);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const retained of this.#resourcesById.values()) this.#disposeResource(retained);
    this.#resourcesById.clear();
    this.#buffersById.clear();
    this.#mapper.dispose();
  }

  #program(identity: TypedProgram): Bindings['program'] {
    let value = this.#programs.get(identity);
    if (value !== undefined) return value;
    const programId = this.#mapper.programIdentity(identity);
    const program = this.#programsById.get(programId)!;
    value = this.#config.schema.program(this.#boundary, program);
    this.#programs.set(identity, value);
    return value;
  }

  #buffer(
    identity: TypedBuffer,
    retained: ReadonlyMap<number, RetainedBuffer<Bindings['buffer']>>,
    candidateValues: ReadonlyMap<number, ReadonlyMap<number, RetainedBuffer<Bindings['buffer']>>>,
    accepted: ReadonlyMap<number, RetainedBuffer<Bindings['buffer']>>,
    reference: string,
  ): Bindings['buffer'] {
    const record = this.#mapper.bufferIdentity(identity);
    const candidate = candidateValues.get(record.id)?.get(record.generation);
    if (candidate !== undefined) return candidate.value;
    const current = retained.get(record.id);
    if (current?.generation === record.generation) return current.value;
    const prior = accepted.get(record.id);
    if (prior?.generation === record.generation) return prior.value;

    // A checkpoint may rebind a retained backing buffer to the generation emitted by its
    // full buffer command while unchanged draws still name an older generation. Resolve that
    // package-owned alias by stable buffer ID and binding identity; never guess across bindings.
    const candidates = candidateValues.get(record.id);
    let candidateAlias: RetainedBuffer<Bindings['buffer']> | undefined;
    if (candidates !== undefined) {
      for (const value of candidates.values()) {
        if (value.programId !== record.programId || value.bindingId !== record.bindingId) continue;
        if (candidateAlias !== undefined && candidateAlias.value !== value.value) {
          candidateAlias = undefined;
          break;
        }
        candidateAlias = value;
      }
    }
    if (candidates !== undefined) {
      if (candidateAlias !== undefined) return candidateAlias.value;
      throw new Error(`${reference} references an unknown buffer binding generation ${record.id}:${record.generation}`);
    }
    if (current?.programId === record.programId && current.bindingId === record.bindingId) return current.value;
    if (prior?.programId === record.programId && prior.bindingId === record.bindingId) return prior.value;
    throw new Error(`${reference} references an unknown buffer binding generation ${record.id}:${record.generation}`);
  }

  #resource(
    identity: TypedResource,
    retained: ReadonlyMap<number, RetainedResource<Bindings['resource']>>,
    values: WeakMap<object, Bindings['resource']>,
  ): Bindings['resource'] {
    const cached = values.get(identity);
    if (cached !== undefined) return cached;
    const record = this.#mapper.resourceIdentity(identity);
    const value = retained.get(record.id)?.value;
    if (value === undefined) throw new Error('command references an unknown resource binding');
    values.set(identity, value);
    return value;
  }

  #material(identity: TypedMaterial | undefined): Bindings['material'] | undefined {
    if (identity === undefined) return undefined;
    let value = this.#materials.get(identity);
    if (value === undefined) {
      value = this.#config.schema.material(this.#boundary, this.#materialInput(this.#mapper.materialBinding(identity)));
      this.#materials.set(identity, value);
    }
    return value;
  }

  #transform(binding: HandleTransformBinding, recordIndex: number): Bindings['transform'] {
    let value = this.#transforms.get(binding);
    if (value === undefined) {
      value = this.#config.schema.transform(this.#boundary, this.#transformInput(binding), recordIndex);
      this.#transforms.set(binding, value);
    }
    return value;
  }

  #bufferDeclaration(programId: number, bindingId: number | 'placement') {
    if (bindingId === 'placement') return Object.freeze({ kind: 'placement' as const });
    const program = this.#programsById.get(programId)!;
    const declaration = program.buffers.find((buffer: CodecBuffer) => (buffer.id as number) === bindingId)!;
    return Object.freeze({ kind: 'codec' as const, value: declaration });
  }

  #disposeResource(resource: RetainedResource<Bindings['resource']>): void {
    resource.lease.dispose();
    resource.payload.dispose();
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('command binding engine is disposed');
  }
}
