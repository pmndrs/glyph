import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import {
  defineTypeGpuConfig,
  type TypeGpuFontSelection,
  type TypeGpuHandle,
  type TypeGpuText,
  type TypeGpuTextOptions,
} from '@pmndrs/glyph/typegpu';
import {
  MOTION_LABELS,
  WAVE,
  bindEditorInput,
  createEditor,
  createRegistry,
  editorMarks,
  fieldSpec,
  flowSpec,
  formatSegments,
  layoutTour,
  liveSpecs,
  motionSpec,
  palette,
  panelBody,
  pickFont,
  plainSpecs,
  richSpecs,
  specLayout,
  specOrigin,
  waveSpec,
  type FontTable,
  type Rect,
  type TextSpec,
} from '@pmndrs/glyph-feature-tour-shared';
import arabicUrl from '@pmndrs/glyph-feature-tour-shared/assets/amiri-arabic.font.glb?url';
import sansUrl from '@pmndrs/glyph-feature-tour-shared/assets/inter-latin.font.glb?url';
import devanagariUrl from '@pmndrs/glyph-feature-tour-shared/assets/noto-sans-devanagari.font.glb?url';
import { d, std, tgpu, type TgpuRenderPass } from 'typegpu';
import '@pmndrs/glyph-feature-tour-shared/style.css';

const canvas = document.querySelector('canvas')!;
const status = document.querySelector<HTMLElement>('#status')!;

// The TypeGPU integration has every capability the panels ask for.
const layout = layoutTour(['spans', 'decorations', 'flow']);
canvas.style.aspectRatio = `${String(layout.width)} / ${String(layout.height)}`;

const ctrl = new AbortController();
export const ready = start(ctrl.signal);
ready.catch((error: unknown) => {
  ctrl.abort();
  status.textContent = error instanceof Error ? error.message : String(error);
});
window.addEventListener('pagehide', () => ctrl.abort(), { once: true });

/** `#rrggbb` as the 0..1 channels a shader constant takes. */
function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
}

/**
 * Glyph hands a colour callback linear light. This canvas stores what it is given, so the page's texts encode their
 * colours for display, and blend there, as the other tours do.
 */
function forDisplay(linear: d.v3f): d.v3f {
  'use gpu';
  const low = linear.mul(12.92);
  const high = std
    .pow(linear, d.vec3f(1 / 2.4))
    .mul(1.055)
    .sub(0.055);
  return std.select(high, low, std.le(linear, d.vec3f(0.0031308)));
}

/** One instanced rectangle in layout pixels: panel backgrounds, the selection and the caret. */
const Quad = d.struct({ rect: d.vec4f, color: d.vec4f });
const MAX_QUADS = 32;
/** The seconds the per-glyph wave reads, supplied to the text draw as a bind group. */
const waveLayout = tgpu.bindGroupLayout({ seconds: { uniform: d.f32 } });

async function start(signal: AbortSignal) {
  if (navigator.gpu === undefined) throw new Error('This example needs a browser with WebGPU support.');
  const root = await tgpu.init();
  signal.addEventListener('abort', () => root.destroy());
  const format = navigator.gpu.getPreferredCanvasFormat();
  const context = root.configureContext({ canvas, alphaMode: 'opaque' });
  signal.addEventListener('abort', () => context.unconfigure());

  // The app's own pipeline, recorded into the same pass as the text and before it.
  const quads = root.createReadonly(d.arrayOf(Quad, MAX_QUADS));
  const viewport = root.createUniform(d.vec2f, [layout.width, layout.height]);
  const quadPipeline = root.createRenderPipeline({
    vertex: tgpu.vertexFn({
      in: { vertexIndex: d.builtin.vertexIndex, instanceIndex: d.builtin.instanceIndex },
      out: { position: d.builtin.position, color: d.vec4f },
    })((input) => {
      'use gpu';
      const quad = quads.$[input.instanceIndex]!;
      // A four-vertex strip: (0,0) (1,0) (0,1) (1,1).
      const index = d.f32(input.vertexIndex);
      const down = std.floor(index * 0.5);
      const corner = d.vec2f(index - down * 2, down);
      const pixel = quad.rect.xy.add(corner.mul(quad.rect.zw));
      return {
        position: d.vec4f((pixel.x * 2) / viewport.$.x - 1, 1 - (pixel.y * 2) / viewport.$.y, 0, 1),
        color: quad.color,
      };
    }),
    fragment: tgpu.fragmentFn({ in: { color: d.vec4f }, out: d.vec4f })((input) => {
      'use gpu';
      return input.color;
    }),
    targets: { format },
    primitive: { topology: 'triangle-strip' },
  });

  // One baked file per face. Inter carries all three raster formats; the other faces are Slug outlines.
  const fonts = {
    sans: {
      bitmap: glyph.fontFace(sansUrl, { format: bitmap({ strikes: [32] }) }),
      msdf: glyph.fontFace(sansUrl, { format: msdf }),
      slug: glyph.fontFace(sansUrl, { format: slug }),
    },
    arabic: { slug: glyph.fontFace(arabicUrl, { format: slug }) },
    devanagari: { slug: glyph.fontFace(devanagariUrl, { format: slug }) },
  } satisfies FontTable<TypeGpuFontSelection>;
  const faces = Object.values(fonts).flatMap((family) => Object.values(family));
  signal.addEventListener('abort', () => {
    for (const face of faces) face.dispose();
  });
  await glyph.init();
  // Two roots: the default pixel projection, and one whose shader callbacks are told which glyph they draw.
  const handle = glyph.handle(
    'feature-tour:typegpu',
    defineTypeGpuConfig({
      root,
      format,
      transformColor: (color) => {
        'use gpu';
        return d.vec4f(forDisplay(color.rgb), color.a);
      },
    }),
  );
  const seconds = root.createUniform(d.f32, 0);
  const waveGroup = root.createBindGroup(waveLayout, { seconds });
  const waveFrom = d.vec3f(...channels(WAVE.from));
  const waveTo = d.vec3f(...channels(WAVE.to));
  const waveHandle = glyph.handle(
    'feature-tour:typegpu:wave',
    defineTypeGpuConfig({
      root,
      format,
      glyphInfo: true,
      transformPosition: (position, view, glyphIndex) => {
        'use gpu';
        const lift = std.sin(waveLayout.$.seconds * WAVE.speed + d.f32(glyphIndex) * WAVE.phase) * WAVE.amplitude;
        return d.vec4f((position.x * 2) / view.x - 1, 1 - ((position.y + lift) * 2) / view.y, position.z, 1);
      },
      transformColor: (color, _fragmentPosition, glyphIndex) => {
        'use gpu';
        const blend = 0.5 + 0.5 * std.sin(d.f32(glyphIndex) * WAVE.phase + waveLayout.$.seconds);
        return d.vec4f(std.mix(waveFrom, waveTo, blend), color.a);
      },
    }),
  );
  signal.addEventListener('abort', () => {
    handle.dispose();
    waveHandle.dispose();
  });
  await Promise.all(faces.map((font) => font.load()));

  let pixelRatio = 1;
  const registry = createRegistry();
  const nodes = new Set<TypeGpuText>();
  /** Creates the text of a spec where its paragraph box starts and registers it under its key. */
  function place(
    spec: TextSpec,
    content: Partial<Pick<TypeGpuTextOptions, 'text' | 'flow'>> = {},
    owner: TypeGpuHandle = handle,
  ): TypeGpuText {
    const at = specOrigin(layout, spec);
    const text = owner.createText({
      ...specLayout(spec),
      font: pickFont<TypeGpuFontSelection>(fonts, spec),
      text: spec.text,
      style: spec.style,
      position: [at.x, at.y],
      rasterPixelRatio: pixelRatio,
      ...content,
    });
    registry.set(spec.key, { text, ...at });
    nodes.add(text);
    return text;
  }

  // Every text that is plain data: one createText call each.
  for (const spec of plainSpecs(layout)) place(spec);

  const editing = specOrigin(layout, fieldSpec);
  const editor = createEditor(place(fieldSpec));

  const live = liveSpecs(0);
  const reflow = place(live.reflow);
  const counter = place(live.counter);

  // Formatted content: the spec's spans become the text, and the flow panel states its regions.
  place(richSpecs.body, { text: formatSegments(richSpecs.body.segments) });
  place(richSpecs.cap, { text: formatSegments(richSpecs.cap.segments) });
  place(flowSpec, { flow: flowSpec.flow });

  const labels = Array.from({ length: MOTION_LABELS }, (_, index) => place(motionSpec(index, 0)));

  place(waveSpec, {}, waveHandle);

  const panelQuads = layout.panels.map((panel) => ({
    rect: d.vec4f(panel.x, panel.y, panel.width, panel.height),
    color: d.vec4f(...channels(palette.panel), 1),
  }));
  let quadCount = 0;

  /** Sets every animation to a time, lays out what changed, and stages the rectangles of the editor. */
  function setTime(time: number): void {
    seconds.write(time);
    const now = liveSpecs(time);
    reflow.update(specLayout(now.reflow));
    counter.update({ text: now.counter.text });
    // Moving a text is a position write: its glyphs are not shaped or laid out again.
    for (const [index, label] of labels.entries()) {
      const spec = motionSpec(index, time);
      const at = specOrigin(layout, spec);
      label.update({ position: [at.x, at.y] });
      registry.set(spec.key, { text: label, ...at });
    }
    glyph.shape();

    // The caret and selection are read after shaping.
    const { caret, selection } = editorMarks(editor, editing);
    const filled = (box: Rect, color: string) => ({
      rect: d.vec4f(box.x, box.y, box.width, box.height),
      color: d.vec4f(...channels(color), 1),
    });
    const staged = [
      ...panelQuads,
      ...selection.slice(0, MAX_QUADS - panelQuads.length - 1).map((box) => filled(box, palette.selection)),
      filled(caret, palette.caret),
    ];
    quadCount = staged.length;
    quads.write([...staged, ...Array.from({ length: MAX_QUADS - staged.length }, () => staged[0]!)]);
  }

  /** Records the frame into a caller-owned pass whose target is the layout, at any pixel density. */
  function record(pass: TgpuRenderPass): void {
    const view = { width: layout.width, height: layout.height };
    quadPipeline.with(pass).draw(4, quadCount);
    handle.draw(pass, view);
    waveHandle.with(waveGroup).draw(pass, view);
  }

  function draw(): void {
    const encoder = root.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context, clearValue: [...channels(palette.canvas), 1] }],
    });
    record(pass);
    pass.end();
    encoder.submit();
  }

  /** Matches the canvas to its CSS size and rasterizes Bitmap strikes for the pixels it now has. */
  function resize(): void {
    const bounds = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(bounds.width * window.devicePixelRatio));
    canvas.height = Math.max(1, Math.round((canvas.width * layout.height) / layout.width));
    const ratio = canvas.width / layout.width;
    if (ratio === pixelRatio) return;
    pixelRatio = ratio;
    for (const text of nodes) text.update({ rasterPixelRatio: ratio });
  }

  let playing = true;
  let frameRequest = 0;
  const origin = performance.now();
  function frame(now: number): void {
    if (signal.aborted || !playing) return;
    setTime((now - origin) / 1000);
    draw();
    status.textContent = `WebGPU · ${String(registry.size)} texts · ${String(layout.panels.length)} panels`;
    frameRequest = requestAnimationFrame(frame);
  }
  /** Stops the clock, so a caller can set times itself. */
  function pause(): void {
    playing = false;
    cancelAnimationFrame(frameRequest);
  }
  signal.addEventListener('abort', pause);

  bindEditorInput(canvas, editor, panelBody(layout, fieldSpec.panel), layout.width, signal);

  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  signal.addEventListener('abort', () => observer.disconnect());
  frameRequest = requestAnimationFrame(frame);

  return {
    root,
    layout,
    editor,
    setTime,
    record,
    pause,
    richText: richSpecs.body.text,
    text: registry.text,
  };
}
