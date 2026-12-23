/// <reference types="@webgpu/types" />
import type { PortableGeometryPayload, PortableResource } from '@pmndrs/glyph';
import {
  createTypeGpuSceneGroup,
  typeGpuColorTarget,
  typeGpuLane,
  typeGpuPipelineInPass,
  typeGpuScene,
  typeGpuShaderRoot,
  type TypeGpuHost,
  type TypeGpuResource,
} from '@pmndrs/glyph/typegpu';
import { glyphExampleSchema } from '@pmndrs/glyph-example-raster';
import {
  TypeGpuGlyphExampleFragmentInput,
  TypeGpuGlyphExampleVertexInput,
  glyphExampleFragment,
  glyphExampleVertex,
} from '@pmndrs/glyph-example-raster/typegpu';
import { d, tgpu } from 'typegpu';

const positionLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x3));
const uvLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x2));
const originLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x2), 'instance');
const sizeLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x2), 'instance');
const colorLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x4), 'instance');

const vertex = tgpu.vertexFn({
  in: {
    instance: d.builtin.instanceIndex,
    position: d.vec3f,
    uv: d.vec2f,
    origin: d.vec2f,
    size: d.vec2f,
    color: d.vec4f,
  },
  out: { position: d.builtin.position, color: d.vec4f, uv: d.vec2f },
})((input) => {
  'use gpu';
  const corner = glyphExampleVertex(
    TypeGpuGlyphExampleVertexInput({
      quadPosition: input.position.xy,
      quadUv: input.uv,
      instance: {
        origin: typeGpuScene.placedOrigin(input.origin, input.instance),
        size: input.size,
        color: input.color,
      },
    }),
  );
  return {
    position: typeGpuScene.projectText(corner.position, typeGpuScene.textOffset(input.instance)),
    color: corner.color,
    uv: corner.quadUv,
  };
});

const fragment = tgpu.fragmentFn({ in: { color: d.vec4f, uv: d.vec2f }, out: d.vec4f })((input) => {
  'use gpu';
  return glyphExampleFragment(TypeGpuGlyphExampleFragmentInput({ color: input.color, quadUv: input.uv }));
});

/** Draws the glyph-example format: one instance per glyph of the geometry that the format supplies. */
export function exampleResource({ options }: TypeGpuHost, payload: PortableResource): TypeGpuResource {
  if (payload.kind !== 'geometry') throw new TypeError('the glyph-example format supplies a geometry');
  const { root } = options;
  const pipeline = typeGpuShaderRoot(options).createRenderPipeline({
    vertex,
    fragment,
    attribs: {
      position: positionLayout.attrib,
      uv: uvLayout.attrib,
      origin: originLayout.attrib,
      size: sizeLayout.attrib,
      color: colorLayout.attrib,
    },
    targets: typeGpuColorTarget(options),
    multisample: { count: options.sampleCount ?? 1 },
    depthStencil: options.depthStencil,
  });
  pipeline.initSync();
  const { attributes, indices, drawRange } = payload;
  const accessorOf = (semantic: 'position' | 'uv') =>
    attributes.find((attribute) => attribute.semantic === semantic)?.accessor;
  const buffers: GPUBuffer[] = [];
  const upload = (accessor: number | undefined, usage: GPUBufferUsageFlags): GPUBuffer => {
    const bytes = accessorBytes(payload, accessor);
    const buffer = root.device.createBuffer({ size: bytes.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    buffers.push(buffer);
    root.device.queue.writeBuffer(buffer, 0, bytes);
    return buffer;
  };
  const position = upload(accessorOf('position'), GPUBufferUsage.VERTEX);
  const uv = upload(accessorOf('uv'), GPUBufferUsage.VERTEX);
  const index = upload(indices?.accessor, GPUBufferUsage.INDEX);
  const first = drawRange?.start ?? 0;
  const count = drawRange?.count ?? index.size / Uint16Array.BYTES_PER_ELEMENT;
  return {
    dispose: () => {
      for (const buffer of buffers) buffer.destroy();
    },
    bind: (lanes) => {
      const lane = glyphExampleSchema.buffers;
      const bound = pipeline
        .with(createTypeGpuSceneGroup(root, lanes))
        .with(positionLayout, position)
        .with(uvLayout, uv)
        .with(originLayout, typeGpuLane(lanes, lane.origin.id))
        .with(sizeLayout, typeGpuLane(lanes, lane.size.id))
        .with(colorLayout, typeGpuLane(lanes, lane.color.id));
      return {
        watchedLanes: [],
        variant: () => 0,
        draw: (pass, bindGroups, _variant, firstRow, rows) =>
          typeGpuPipelineInPass(root, bound, pass, bindGroups)
            .withIndexBuffer(index, 'uint16')
            .drawIndexed(count, rows, first, 0, firstRow),
      };
    },
  };
}

function accessorBytes(geometry: PortableGeometryPayload, index: number | undefined): Uint8Array<ArrayBuffer> {
  const accessor = index === undefined ? undefined : geometry.accessors[index];
  const view = accessor?.view === undefined ? undefined : geometry.views[accessor.view];
  if (accessor === undefined || view === undefined) throw new TypeError('the glyph-example geometry is incomplete');
  const start = view.offset + (accessor.offset ?? 0);
  const scalarBytes = accessor.componentType === 'u16' ? 2 : 4;
  return geometry.bytes.slice(start, start + accessor.count * accessor.components * scalarBytes);
}
