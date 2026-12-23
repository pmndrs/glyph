import tgpu, { d, std, type TgpuRenderPipeline, type TgpuRoot } from 'typegpu';

import { ColorGlyphTable, hasTile, isPicture, isSingle } from '../../color/glyph-table.js';
import { COLOR_ATLAS_WIDTH } from '../../color/atlas.js';
import { colorSetSource } from '../../color/set.js';
import type { CodecBufferId, PortableResource } from '../../index.js';
import { colorSchema } from '../../raster/color.js';
import {
  colorOutlineCoverage,
  colorOutlinePoint,
  colorSingle,
  colorTextFragment,
  colorTileSlot,
  isColorSingle,
  TypeGpuColorOutline,
  TypeGpuColorRow,
} from '../../shaders/typegpu/color.js';
import { slugDilate } from '../../shaders/typegpu/slug/core/dilate.js';
import {
  TYPEGPU_GLYPH_INFO_BUFFER_ID,
  TYPEGPU_PLACEMENT_SLOT_BUFFER_ID,
  TYPEGPU_TRANSFORM_INDEX_BUFFER_ID,
} from './codec.js';
import { ColorFontBuffers, ColorTiles, withColorFont, type ColorFontLayout } from './color-tiles.js';
import {
  colorTransform,
  corner,
  drawGlyph,
  publishesGlyphInfo,
  recordDraw,
  sceneFunctions,
  shaderRoot,
  target,
  type PipelineOptions,
  type SceneLayout,
  type TypeGpuResource,
} from './pipeline.js';

/** One group, as Slug's page: a caller may bring up to two of its own. */
const colorPage = tgpu.bindGroupLayout({
  viewport: { uniform: d.vec2f },
  placementSlots: { storage: d.arrayOf(d.u32), access: 'readonly', visibility: ['vertex'] },
  placements: { storage: d.arrayOf(d.vec2f), access: 'readonly', visibility: ['vertex'] },
  transformIndices: { storage: d.arrayOf(d.u32), access: 'readonly', visibility: ['vertex'] },
  transforms: { storage: d.arrayOf(d.vec2f), access: 'readonly', visibility: ['vertex'] },
  index: { texture: d.texture2d(d.u32), visibility: ['vertex'] },
  rows: { storage: d.arrayOf(TypeGpuColorRow), access: 'readonly', visibility: ['vertex'] },
  table: { storage: d.arrayOf(d.vec4f), access: 'readonly', visibility: ['vertex', 'fragment'] },
  headers: { texture: d.texture2d(d.u32), visibility: ['fragment'] },
  curves: { texture: d.texture2d(d.u32), visibility: ['fragment'] },
});
/** Only the shader of whole glyphs shows tiles, and only once there is a texture of them. */
const tilePage = tgpu.bindGroupLayout({
  tiles: { texture: d.texture2dArray(d.f32), visibility: ['fragment'] },
  sampler: { sampler: 'filtering', visibility: ['fragment'] },
});
const scene = sceneFunctions(colorPage as unknown as SceneLayout);
const placeLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x4), 'instance');
const colorLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x4), 'instance');
const glyphLayout = tgpu.vertexLayout(d.disarrayOf(d.uint32x2), 'instance');
const infoLayout = tgpu.vertexLayout(d.disarrayOf(d.float32x4), 'instance');

const flat = d.interpolate('flat', d.vec4f);
const infoVaryings = { glyphIndex: d.interpolate('flat', d.u32), glyphOrigin: d.interpolate('flat', d.vec2f) };
const attributes = {
  index: d.builtin.vertexIndex,
  instance: d.builtin.instanceIndex,
  place: d.vec4f,
  color: d.vec4f,
  glyph: d.vec2u,
  glyphInfo: d.vec4f,
};

/** The row of the instance's glyph, or -1 for one that draws nothing. */
function rowOf(glyph: number): number {
  'use gpu';
  const at = d.vec2i(d.i32(glyph % COLOR_ATLAS_WIDTH), d.i32(std.intdiv(glyph, COLOR_ATLAS_WIDTH)));
  return d.i32(std.textureLoad(colorPage.$.index, at, 0).x) - 1;
}

const Corner = d.struct({ position: d.vec4f, point: d.vec2f });

/** A corner of a glyph's quad, grown by the pixel its antialiased edge needs, with its point in font units. */
function glyphCorner(vertex: number, instance: number, place: d.v4f, row: d.InferGPU<typeof TypeGpuColorRow>) {
  'use gpu';
  const unit = corner(vertex);
  const size = row.bounds.zw.sub(row.bounds.xy);
  // The unit quad runs down from its upper left corner; the glyph's own space runs up.
  const point = d.vec2f(row.bounds.x + unit.x * size.x, row.bounds.w - unit.y * size.y);
  const scale = place.z / row.program.w;
  const origin = scene.placedOrigin(place.xy, instance);
  const offset = scene.textOffset(instance);
  const local = d.vec2f(origin.x, -origin.y).add(point.mul(scale));
  const clip = scene.projectText(d.vec3f(local, 0), offset);
  const dx = scene.projectText(d.vec3f(local.x + 1, local.y, 0), offset).sub(clip);
  const dy = scene.projectText(d.vec3f(local.x, local.y + 1, 0), offset).sub(clip);
  const dilated = slugDilate(
    d.vec2f(0),
    d.vec2f(unit.x - 0.5, 0.5 - unit.y),
    point,
    1 / std.max(scale, 1e-30),
    d.vec4f(dx.x, dy.x, 0, clip.x),
    d.vec4f(dx.y, dy.y, 0, clip.y),
    d.vec4f(dx.w, dy.w, 0, clip.w),
    scene.viewportSize(),
  );
  return Corner({ position: scene.projectText(d.vec3f(local.add(dilated.xy), 0), offset), point: dilated.zw });
}

/** Tells the config's callbacks which glyph a vertex belongs to; returns its origin. */
function tellGlyph(info: d.v4f, instance: number): d.v2f {
  'use gpu';
  const origin = scene.placedOrigin(info.xy, instance).add(scene.textOffset(instance));
  drawGlyph(d.u32(info.z), origin);
  return origin;
}

/** Draws glyphs of one outline in one color as ordinary text is drawn, and leaves out all others. */
function singlePipeline(options: PipelineOptions, info: boolean): TgpuRenderPipeline {
  const varyings = {
    coordinate: d.vec2f,
    ink: flat,
    matrix: flat,
    placed: flat,
    bandTransform: flat,
    last: flat,
    evenOdd: d.interpolate('flat', d.f32),
    ...infoVaryings,
  };
  const vertex = tgpu.vertexFn({ in: stageInput(info), out: { position: d.builtin.position, ...varyings } })((
    input,
  ) => {
    'use gpu';
    let origin = d.vec2f(0);
    let index = d.u32(0);
    if (info) {
      origin = tellGlyph(input.glyphInfo, input.instance);
      index = d.u32(input.glyphInfo.z);
    }
    const row = rowOf(input.glyph.x);
    const glyph = TypeGpuColorRow(colorPage.$.rows[std.max(row, 0)]!);
    const single = colorSingle(d.i32(glyph.program.x), input.color);
    const placed = glyphCorner(input.index, input.instance, input.place, glyph);
    // A quad without extent for a glyph this shader does not draw.
    const drawn = row >= 0 && isColorSingle(glyph.program);
    return {
      position: std.select(d.vec4f(0), placed.position, drawn),
      coordinate: colorOutlinePoint(single.outline, placed.point),
      ink: single.ink,
      matrix: single.outline.matrix,
      placed: single.outline.placed,
      bandTransform: single.outline.bandTransform,
      last: single.outline.last,
      evenOdd: single.evenOdd,
      glyphIndex: index,
      glyphOrigin: origin,
    };
  });
  const fragment = tgpu.fragmentFn({ in: { position: d.builtin.position, ...varyings }, out: d.vec4f })((input) => {
    'use gpu';
    if (info) {
      drawGlyph(input.glyphIndex, input.glyphOrigin);
    }
    const outline = TypeGpuColorOutline({
      matrix: input.matrix,
      placed: input.placed,
      bandTransform: input.bandTransform,
      last: input.last,
    });
    const covered = colorOutlineCoverage(outline, input.coordinate, std.fwidth(input.coordinate), input.evenOdd > 0.5);
    return colorTransform.$(d.vec4f(input.ink.xyz, input.ink.w * covered), input.position);
  });
  return withColorFont(shaderRoot(options), colorPage as unknown as ColorFontLayout).createRenderPipeline({
    vertex,
    fragment,
    ...state(options, info),
  });
}

/** Draws glyphs of every kind. */
function completePipeline(options: PipelineOptions, info: boolean): TgpuRenderPipeline {
  const varyings = { point: d.vec2f, color: d.vec4f, bounds: flat, program: flat, place: flat, ...infoVaryings };
  const vertex = tgpu.vertexFn({ in: stageInput(info), out: { position: d.builtin.position, ...varyings } })((
    input,
  ) => {
    'use gpu';
    let origin = d.vec2f(0);
    let index = d.u32(0);
    if (info) {
      origin = tellGlyph(input.glyphInfo, input.instance);
      index = d.u32(input.glyphInfo.z);
    }
    const row = rowOf(input.glyph.x);
    const glyph = TypeGpuColorRow(colorPage.$.rows[std.max(row, 0)]!);
    const placed = glyphCorner(input.index, input.instance, input.place, glyph);
    return {
      position: std.select(d.vec4f(0), placed.position, row >= 0),
      point: placed.point,
      color: input.color,
      bounds: glyph.bounds,
      program: glyph.program,
      place: glyph.place,
      glyphIndex: index,
      glyphOrigin: origin,
    };
  });
  const fragment = tgpu.fragmentFn({ in: { position: d.builtin.position, ...varyings }, out: d.vec4f })((input) => {
    'use gpu';
    if (info) {
      drawGlyph(input.glyphIndex, input.glyphOrigin);
    }
    const row = TypeGpuColorRow({ bounds: input.bounds, program: input.program, place: input.place });
    const dx = std.dpdx(input.point);
    const dy = std.dpdy(input.point);
    const color = colorTextFragment(
      row,
      input.color,
      input.point,
      dx,
      dy,
      d.vec2f(std.textureDimensions(tilePage.$.tiles).xy),
    );
    return colorTransform.$(color, input.position);
  });
  return withColorFont(shaderRoot(options), colorPage as unknown as ColorFontLayout)
    .with(colorTileSlot, (uv, page, dx, dy) => {
      'use gpu';
      return std.textureSampleGrad(tilePage.$.tiles, tilePage.$.sampler, uv, page, dx, dy);
    })
    .createRenderPipeline({ vertex, fragment, ...state(options, info) });
}

/** A config that does not publish glyph info has no such lane to read. */
function stageInput(info: boolean): typeof attributes {
  if (info) return attributes;
  const { glyphInfo: _glyphInfo, ...own } = attributes;
  return own as typeof attributes;
}

function state(options: PipelineOptions, info: boolean) {
  const attribs = { place: placeLayout.attrib, color: colorLayout.attrib, glyph: glyphLayout.attrib };
  return {
    attribs: (info ? { ...attribs, glyphInfo: infoLayout.attrib } : attribs) as typeof attribs & {
      readonly glyphInfo: typeof infoLayout.attrib;
    },
    targets: target(options),
    multisample: { count: options.sampleCount ?? 1 },
    depthStencil: options.depthStencil,
  };
}

const tilesOf = new WeakMap<TgpuRoot, ColorTiles>();

export function colorTiles(root: TgpuRoot): ColorTiles {
  let tiles = tilesOf.get(root);
  if (tiles === undefined) tilesOf.set(root, (tiles = new ColorTiles(root)));
  return tiles;
}

interface Admitted {
  /** Rows of glyphs that show a tile. */
  readonly tiled: readonly number[];
  readonly paints: boolean;
}

/** A pipeline compiled beside the draws that go on, so that no other text waits for it. */
interface Compiling {
  readonly pipeline: TgpuRenderPipeline;
  ready: boolean;
}

export function colorResource(options: PipelineOptions, payload: PortableResource): TypeGpuResource {
  if (payload.kind !== 'buffer') throw new Error('Expected the glyphs of a color font');
  const { root } = options;
  const info = publishesGlyphInfo(options);
  const tiles = colorTiles(root);
  const source = colorSetSource(payload.bytes);
  let glyphCount = 0;
  for (const glyph of source.glyphs) glyphCount = Math.max(glyphCount, glyph + 1);
  const font = new ColorFontBuffers(root, new ColorGlyphTable(source, Math.max(glyphCount, 1)));
  tiles.add(font);
  const compile = (pipeline: TgpuRenderPipeline): Compiling => {
    const compiling: Compiling = { pipeline, ready: false };
    tiles.track(pipeline.initAsync().then(() => void (compiling.ready = true)));
    return compiling;
  };
  const single = compile(singlePipeline(options, info));
  let complete: Compiling | undefined;
  return {
    dispose() {
      tiles.remove(font);
      font.dispose();
    },
    bind(lanes) {
      const lane = (id: CodecBufferId): GPUBuffer => {
        const buffer = lanes.buffers.get(id);
        if (buffer === undefined) throw new Error('TypeGPU color draw is missing one of its lanes');
        return buffer;
      };
      const { place, color, glyph } = colorSchema.buffers;
      const glyphLane = lanes.bytes.get(glyph.id)!;
      const admitted = new Map<string, Admitted>();
      let admittedStep = font.glyphs.step;
      const admit = (first: number, count: number): Admitted => {
        if (admittedStep !== font.glyphs.step) {
          admittedStep = font.glyphs.step;
          admitted.clear();
        }
        const key = `${first}:${count}`;
        let found = admitted.get(key);
        if (found === undefined) {
          const words = new Uint32Array(glyphLane.buffer, glyphLane.byteOffset, glyphLane.byteLength >>> 2);
          const tiled = new Set<number>();
          let paints = false;
          for (let instance = first; instance < first + count; instance += 1) {
            const row = font.glyphs.row(words[instance * 2]!);
            if (row < 0) continue;
            const program = font.glyphs.programs[row]!;
            if (!isSingle(program)) complete ??= compile(completePipeline(options, info));
            if (!hasTile(program)) continue;
            tiled.add(row);
            paints ||= !isPicture(program);
          }
          admitted.set(key, (found = { tiled: [...tiled], paints }));
        }
        return found;
      };
      let bound: { readonly single: TgpuRenderPipeline; complete?: TgpuRenderPipeline } | undefined;
      let generation = -1;
      let tilesShown = -1;
      const bind = (pipeline: TgpuRenderPipeline): TgpuRenderPipeline => {
        const group = root.createBindGroup(colorPage, {
          viewport: lanes.viewport,
          placementSlots: lane(TYPEGPU_PLACEMENT_SLOT_BUFFER_ID),
          placements: lanes.placementTable,
          transformIndices: lane(TYPEGPU_TRANSFORM_INDEX_BUFFER_ID),
          transforms: lanes.transformTable,
          index: font.index.view,
          rows: font.rows.gpu,
          table: font.table.gpu,
          headers: font.headers.view,
          curves: font.curves.view,
        });
        const drawn = pipeline
          .with(group)
          .with(placeLayout, lane(place.id))
          .with(colorLayout, lane(color.id))
          .with(glyphLayout, lane(glyph.id));
        return info ? drawn.with(infoLayout, lane(TYPEGPU_GLYPH_INFO_BUFFER_ID)) : drawn;
      };
      const bindTiles = (pipeline: TgpuRenderPipeline): TgpuRenderPipeline =>
        pipeline.with(root.createBindGroup(tilePage, { tiles: tiles.view, sampler: tiles.sampler }));
      return {
        watchedLanes: [glyphLane],
        variant() {
          admitted.clear();
          return 0;
        },
        draw(pass, bindGroups, _variant, first, count) {
          const { tiled, paints } = admit(first, count);
          if (tiled.length > 0) tiles.use(font, tiled, paints);
          font.update();
          const whole = complete?.ready === true;
          if (!whole && !single.ready) return;
          if (bound === undefined || generation !== font.generation) {
            generation = font.generation;
            bound = { single: bind(single.pipeline) };
          }
          if (whole && (bound.complete === undefined || tilesShown !== tiles.generation)) {
            tilesShown = tiles.generation;
            bound.complete = bindTiles(bind(complete!.pipeline));
          }
          recordDraw(root, whole ? bound.complete! : bound.single, pass, bindGroups, first, count);
        },
      };
    },
  };
}
