import tgpu, { d, std, type TgpuRenderPipeline } from 'typegpu';
import { decorationSchema } from '../../config/decoration.js';
import type { CodecBufferId } from '../../index.js';
import { snapClipAxis, snapDecorationClipAxis } from '../../shaders/typegpu/bitmap-shader.js';
import { decorationPaint, decorationPosition } from '../../shaders/typegpu/decoration-shader.js';
import { TYPEGPU_GLYPH_INFO_BUFFER_ID, TYPEGPU_TRANSFORM_INDEX_BUFFER_ID } from './codec.js';
import {
  colorTransform,
  corner,
  drawGlyph,
  publishesGlyphInfo,
  recordDraw,
  shaderRoot,
  target,
  textFunctions,
  type PipelineOptions,
  type TextLanes,
  type TextLayout,
  type TypeGpuResource,
} from './pipeline.js';

/** A decoration rectangle is already in its text's space, so it reads no placements: only whose text it belongs to. */
const text = tgpu.bindGroupLayout({
  viewport: { uniform: d.vec2f },
  transformIndices: { storage: d.arrayOf(d.u32), access: 'readonly', visibility: ['vertex'] },
  transforms: { storage: d.arrayOf(d.vec2f), access: 'readonly', visibility: ['vertex'] },
});
const textScene = textFunctions(text as unknown as TextLayout);
// Each attribute needs its own layout identity, even when its physical shape matches.
const rectLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x4), 'instance');
const packedLayout = tgpu.vertexLayout(d.disarrayOf(d.uint32x2), 'instance');
const baselineLayout = tgpu.vertexLayout(d.disarrayOf(d.float32), 'instance');
const glyphInfoLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x4), 'instance');

/** The glyph info of a rectangle: the pen origin of the first glyph it runs under, that glyph's index and the last's. */
interface DecorationGlyphInput {
  readonly glyphInfo: d.v4f;
}
interface DecorationGlyphVarying {
  readonly glyphSpan: number;
  readonly glyphOrigin: d.v2f;
}
/** The glyph under a point of the rectangle: indices grow along the inline axis, so each end names its own glyph. */
function drawSpannedGlyph(span: number, origin: d.v2f): void {
  'use gpu';
  drawGlyph(d.u32(span + 0.5), origin);
}

type Corner = (rect: d.v4f, unit: d.v2f, baseline: number, offset: d.v2f) => d.v4f;
const plainCorner: Corner = (rect, unit, _baseline, offset) => {
  'use gpu';
  return textScene.projectText(decorationPosition(rect, d.vec3f(unit, 0)), offset);
};
/**
 * A pixel-snapped text's corner: placed along the block axis from its line's snapped baseline, so a line keeps its
 * whole-pixel distance from the snapped glyphs over it.
 */
const snappedCorner: Corner = (rect, unit, baseline, offset) => {
  'use gpu';
  const top = textScene.projectText(decorationPosition(rect, d.vec3f(unit.x, 0, 0)), offset);
  const bottom = textScene.projectText(decorationPosition(rect, d.vec3f(unit.x, 1, 0)), offset);
  const line = textScene.projectText(d.vec3f(rect.x + unit.x * rect.z, -baseline, 0), offset);
  const clip = std.mix(top, bottom, unit.y);
  const viewport = textScene.viewportSize();
  return d.vec4f(
    snapClipAxis(clip.x, clip.w, viewport.x),
    snapDecorationClipAxis(top.yw, bottom.yw, line.yw, unit.y, clip.w, viewport.y),
    clip.z,
    clip.w,
  );
};

/** Underlines, overlines and line-throughs: solid rectangles with no raster resource, one program for a whole root. */
export function decorationResource(options: PipelineOptions): TypeGpuResource<TextLanes> {
  const { root } = options;
  const info = publishesGlyphInfo(options);
  const program = (snapped: boolean): TgpuRenderPipeline => {
    const place = snapped ? snappedCorner : plainCorner;
    const vertexIn = {
      index: d.builtin.vertexIndex,
      instance: d.builtin.instanceIndex,
      rect: d.vec4f,
      packed: d.vec2u,
      ...(snapped ? { baseline: d.f32 } : {}),
      ...(info ? { glyphInfo: d.vec4f } : {}),
    };
    const varyings = {
      position: d.builtin.position,
      color: d.vec4f,
      ...(info ? { glyphSpan: d.f32, glyphOrigin: d.interpolate('flat', d.vec2f) } : {}),
    };
    type VertexIn = Omit<typeof vertexIn, 'baseline' | 'glyphInfo'>;
    type Varyings = Omit<typeof varyings, 'glyphSpan' | 'glyphOrigin'>;
    const vertex = tgpu.vertexFn({ in: vertexIn as VertexIn, out: varyings as Varyings })((input) => {
      'use gpu';
      const unit = corner(input.index);
      const offset = textScene.textOffset(input.instance);
      let baseline = d.f32(0);
      if (snapped) baseline = (input as typeof input & { readonly baseline: number }).baseline;
      if (info) {
        const spanned = (input as typeof input & DecorationGlyphInput).glyphInfo;
        const glyphSpan = std.mix(spanned.z, spanned.w, unit.x);
        const glyphOrigin = spanned.xy.add(offset);
        drawSpannedGlyph(glyphSpan, glyphOrigin);
        return {
          position: place(input.rect, unit, baseline, offset),
          color: decorationPaint(input.packed),
          glyphSpan,
          glyphOrigin,
        };
      }
      return { position: place(input.rect, unit, baseline, offset), color: decorationPaint(input.packed) };
    });
    const fragment = tgpu.fragmentFn({ in: varyings as Varyings, out: d.vec4f })((input) => {
      'use gpu';
      if (info) {
        // Each field is read on its own: an entry point's inputs are parameters, not a value that can be copied.
        const glyphSpan = (input as typeof input & DecorationGlyphVarying).glyphSpan;
        const glyphOrigin = (input as typeof input & DecorationGlyphVarying).glyphOrigin;
        drawSpannedGlyph(glyphSpan, glyphOrigin);
      }
      return colorTransform.$(input.color, input.position);
    });
    const created = shaderRoot(options).createRenderPipeline({
      vertex,
      fragment,
      attribs: {
        rect: rectLayout.attrib,
        packed: packedLayout.attrib,
        ...(snapped ? { baseline: baselineLayout.attrib } : {}),
        ...(info ? { glyphInfo: glyphInfoLayout.attrib } : {}),
      },
      targets: target(options),
      multisample: { count: options.sampleCount ?? 1 },
      depthStencil: options.depthStencil,
    });
    created.initSync();
    return created;
  };
  // Compiled by the first decoration drawn, plain and snapped apart: a root whose texts have none compiles neither.
  let plainPipeline: TgpuRenderPipeline | undefined;
  let snappedPipeline: TgpuRenderPipeline | undefined;
  return {
    dispose() {},
    bind(lanes) {
      const lane = (id: CodecBufferId): GPUBuffer => {
        const buffer = lanes.buffers.get(id);
        if (buffer === undefined) throw new Error('TypeGPU decoration draw is missing one of its lanes');
        return buffer;
      };
      const b = decorationSchema.buffers;
      const group = root.createBindGroup(text, {
        viewport: lanes.viewport,
        transformIndices: lane(TYPEGPU_TRANSFORM_INDEX_BUFFER_ID),
        transforms: lanes.transformTable,
      });
      const withLanes = (unbound: TgpuRenderPipeline): TgpuRenderPipeline => {
        const bound = unbound.with(group).with(rectLayout, lane(b.rect.id)).with(packedLayout, lane(b.packed.id));
        return info ? bound.with(glyphInfoLayout, lane(TYPEGPU_GLYPH_INFO_BUFFER_ID)) : bound;
      };
      let plainDrawn: TgpuRenderPipeline | undefined;
      let snappedDrawn: TgpuRenderPipeline | undefined;
      return {
        watchedLanes: [],
        variant: () => 0,
        draw(pass, bindGroups, _variant, first, count, pixelSnapping) {
          const selected = pixelSnapping
            ? (snappedDrawn ??= withLanes((snappedPipeline ??= program(true))).with(
                baselineLayout,
                lane(b.baseline.id),
              ))
            : (plainDrawn ??= withLanes((plainPipeline ??= program(false))));
          recordDraw(root, selected, pass, bindGroups, first, count);
        },
      };
    },
  };
}
