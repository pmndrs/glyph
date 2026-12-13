import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import { defineTypeGpuConfig, type TypeGpuFontSelection, type TypeGpuText } from '@pmndrs/glyph/typegpu';
import {
  EDITING_TEXT,
  MOTION_LABELS,
  REFLOW_ESSAY,
  TITLE,
  WAVE,
  WAVE_TEXT,
  counterText,
  createEditor,
  layoutTour,
  motionLabel,
  motionPose,
  palette,
  reflowWidth,
  specs,
  type FontKey,
  type FormatKey,
  type PanelId,
  type PlacedText,
  type Rect,
} from '@pmndrs/glyph-feature-tour-shared';
import arabicUrl from '@pmndrs/glyph-feature-tour-shared/assets/amiri-arabic.font.glb?url';
import sansUrl from '@pmndrs/glyph-feature-tour-shared/assets/inter-latin.font.glb?url';
import devanagariUrl from '@pmndrs/glyph-feature-tour-shared/assets/noto-sans-devanagari.font.glb?url';
import { d, std, tgpu, type TgpuRenderPass } from 'typegpu';
import './style.css';

const canvas = document.querySelector('canvas')!;
const status = document.querySelector<HTMLElement>('#status')!;

// The TypeGPU integration takes plain strings: no spans, decorations or flow regions, so those panels are left out.
const layout = layoutTour([]);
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
  };
  const faces = Object.values(fonts).flatMap((family) => Object.values(family));
  signal.addEventListener('abort', () => {
    for (const face of faces) face.dispose();
  });
  function face(font: FontKey, formatKey: FormatKey): TypeGpuFontSelection {
    const found = (fonts as Partial<Record<FontKey, Partial<Record<FormatKey, TypeGpuFontSelection>>>>)[font]?.[
      formatKey
    ];
    if (found === undefined) throw new Error(`The tour bakes no ${formatKey} face for ${font}`);
    return found;
  }

  await glyph.init();
  // Two roots: the default pixel projection, and one whose shader callbacks are told which glyph they draw.
  const handle = glyph.handle('feature-tour:typegpu', defineTypeGpuConfig({ root, format }));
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

  const panels = new Map(layout.panels.map((panel) => [panel.id, panel]));
  const body = (id: PanelId): Rect => {
    const panel = panels.get(id);
    if (panel === undefined) throw new Error(`The tour has no ${id} panel`);
    return panel.body;
  };
  let pixelRatio = 1;
  const texts = new Map<string, PlacedText & { readonly text: TypeGpuText }>();
  /** Creates a text at a canvas position and registers it under its key. */
  function place(
    key: string,
    x: number,
    y: number,
    options: Omit<Parameters<typeof handle.createText>[0], 'position' | 'rasterPixelRatio'>,
    owner = handle,
  ): TypeGpuText {
    const text = owner.createText({ ...options, position: [x, y], rasterPixelRatio: pixelRatio });
    texts.set(key, { text, x, y });
    return text;
  }

  for (const panel of layout.panels) {
    place(`${panel.id}/title`, panel.x + TITLE.x, panel.y + TITLE.y, {
      font: fonts.sans.msdf,
      text: panel.title,
      style: TITLE.style,
      layout: { wrap: 'none' },
    });
  }
  // Every text that is plain data: one createText call each.
  for (const spec of specs) {
    if (!panels.has(spec.panel)) continue;
    const origin = body(spec.panel);
    place(spec.key, origin.x + spec.x, origin.y + spec.y, {
      font: face(spec.font, spec.format),
      text: spec.text,
      style: spec.style,
      ...(spec.layout === undefined ? {} : { layout: spec.layout }),
      ...(spec.constraints === undefined ? {} : { constraints: spec.constraints }),
    });
  }

  const editing = body('editing');
  const field = place('editing/field', editing.x, editing.y, {
    font: fonts.sans.msdf,
    text: EDITING_TEXT,
    style: { fontSize: 22, color: palette.ink },
    constraints: { width: { mode: 'exact', size: editing.width } },
  });
  const editor = createEditor(field);

  const live = body('live');
  const reflow = place('live/reflow', live.x, live.y, {
    font: fonts.sans.slug,
    text: REFLOW_ESSAY,
    style: { fontSize: 14, color: palette.ink },
    constraints: { width: { mode: 'exact', size: reflowWidth(0) } },
  });
  const counter = place('live/counter', live.x, live.y + 180, {
    font: fonts.sans.bitmap,
    text: counterText(0),
    style: { fontSize: 24, color: palette.amber },
    layout: { wrap: 'none' },
  });

  const motion = body('motion');
  const labels = Array.from({ length: MOTION_LABELS }, (_, index) => {
    const label = motionLabel(index);
    const pose = motionPose(index, 0);
    return place(`motion/${String(index)}`, motion.x + pose.x, motion.y + pose.y, {
      font: face('sans', label.format),
      text: label.text,
      style: label.style,
      layout: { wrap: 'none' },
    });
  });

  const wave = body('glyphInfo');
  place(
    'glyphInfo/wave',
    wave.x + WAVE.x,
    wave.y + WAVE.y,
    {
      font: fonts.sans.msdf,
      text: WAVE_TEXT,
      style: { fontSize: WAVE.fontSize, color: palette.ink },
      layout: { wrap: 'none' },
    },
    waveHandle,
  );

  const panelQuads = layout.panels.map((panel) => ({
    rect: d.vec4f(panel.x, panel.y, panel.width, panel.height),
    color: d.vec4f(...channels(palette.panel), 1),
  }));
  let quadCount = 0;

  /** Sets every animation to a time, lays out what changed, and stages the rectangles of the editor. */
  function setTime(time: number): void {
    seconds.write(time);
    reflow.update({ constraints: { width: { mode: 'exact', size: reflowWidth(time) } } });
    counter.update({ text: counterText(time) });
    // Moving a text is a position write: its glyphs are not shaped or laid out again.
    for (const [index, label] of labels.entries()) {
      const pose = motionPose(index, time);
      const x = motion.x + pose.x;
      const y = motion.y + pose.y;
      label.update({ position: [x, y] });
      texts.set(`motion/${String(index)}`, { text: label, x, y });
    }
    glyph.shape();

    // The caret and selection are read after shaping, in the field's own coordinates.
    const geometry = editor.geometry();
    const placed = (box: Rect, color: string) => ({
      rect: d.vec4f(editing.x + box.x, editing.y + box.y, box.width, box.height),
      color: d.vec4f(...channels(color), 1),
    });
    const staged = [
      ...panelQuads,
      ...geometry.selection.slice(0, MAX_QUADS - panelQuads.length - 1).map((box) => placed(box, palette.selection)),
      placed({ ...geometry.caret, x: geometry.caret.x - 1, width: 2 }, palette.caret),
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
    for (const { text } of texts.values()) text.update({ rasterPixelRatio: ratio });
  }

  let playing = true;
  let frameRequest = 0;
  const origin = performance.now();
  function frame(now: number): void {
    if (signal.aborted || !playing) return;
    setTime((now - origin) / 1000);
    draw();
    status.textContent = `WebGPU · ${String(texts.size)} texts · ${String(layout.panels.length)} panels`;
    frameRequest = requestAnimationFrame(frame);
  }
  /** Stops the clock, so a caller can set times itself. */
  function pause(): void {
    playing = false;
    cancelAnimationFrame(frameRequest);
  }
  signal.addEventListener('abort', pause);

  /** A pointer position in the editing field's own coordinates. */
  function fieldPoint(event: PointerEvent): { x: number; y: number } | undefined {
    const bounds = canvas.getBoundingClientRect();
    const scale = layout.width / bounds.width;
    const x = (event.clientX - bounds.left) * scale - editing.x;
    const y = (event.clientY - bounds.top) * scale - editing.y;
    return x >= -8 && y >= -8 && x <= editing.width + 8 && y <= editing.height + 8 ? { x, y } : undefined;
  }
  canvas.addEventListener(
    'pointerdown',
    (event) => {
      const point = fieldPoint(event);
      if (point === undefined) return;
      editor.pointTo(point, event.shiftKey);
    },
    { signal },
  );
  canvas.addEventListener('dblclick', () => editor.select('word'), { signal });
  canvas.addEventListener(
    'keydown',
    (event) => {
      const unit = event.altKey || event.ctrlKey ? 'word' : 'grapheme';
      const arrows = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;
      if (event.key in arrows) {
        const direction = arrows[event.key as keyof typeof arrows];
        editor.move(direction, direction === 'up' || direction === 'down' ? 'line' : unit, event.shiftKey);
      } else if (event.key === 'Backspace') editor.deleteBackward();
      else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) editor.insert(event.key);
      else return;
      event.preventDefault();
    },
    { signal },
  );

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
    text(key: string): PlacedText {
      const placed = texts.get(key);
      if (placed === undefined) throw new Error(`The tour has no text ${key}`);
      return placed;
    },
  };
}
