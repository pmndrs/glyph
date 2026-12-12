import { Container3D, FlatMaterial, View3D, type ShaderBit } from '@pixi/3d';
import { bitmap, glyph, msdf, slug, span, txt, type TextFlowPoint } from '@pmndrs/glyph';
import {
  definePixi3DConfig,
  Pixi3DTextMaterial,
  type Pixi3DFontSelection,
  type Pixi3DText,
  type Pixi3DTextOptions,
} from '@pmndrs/glyph/pixi3d';
import {
  BODY,
  EDITING_TEXT,
  FLOW_DISC,
  FLOW_ESSAY,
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
import { Application, Graphics } from 'pixi.js';
import './style.css';

const canvas = document.querySelector('canvas')!;
const status = document.querySelector<HTMLElement>('#status')!;
/** `?backend=webgl` draws through WebGL2; the default is WebGPU. */
const backend = new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';

const layout = layoutTour(['spans', 'decorations', 'flow']);
canvas.style.aspectRatio = `${String(layout.width)} / ${String(layout.height)}`;

const ctrl = new AbortController();
export const ready = start(ctrl.signal);
ready.catch((error: unknown) => {
  ctrl.abort();
  status.textContent = error instanceof Error ? error.message : String(error);
});
window.addEventListener('pagehide', () => ctrl.abort(), { once: true });

/** `#rrggbb` as the display-space RGBA a material field takes. */
function rgba(hex: string): number[] {
  return [...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255), 1];
}

/**
 * A shader bit appended after Glyph's raster bit. `aGlyphInfo` is the glyph's pen origin and its index in the text's
 * layout, the same for the four vertices of a glyph, so every glyph rides the wave whole and takes one colour.
 */
const waveBit: ShaderBit = {
  name: 'featureTourGlyphWave',
  attributes: { aGlyphInfo: 'float32x4' },
  interStage: { vGlyphWaveBlend: 'f32' },
  bindings: { material: { waveSeconds: 'f32', waveFrom: 'vec4<f32>', waveTo: 'vec4<f32>' } },
  gpu: {
    vertex: {
      // The paragraph space of `position` has +Y up, so a lift down the page is subtracted.
      beforeTransform: `{
  position.y -= sin(material.waveSeconds * ${WAVE.speed.toFixed(1)} + input.aGlyphInfo.z * ${WAVE.phase.toFixed(1)}) * ${WAVE.amplitude.toFixed(1)};
}`,
      end: `{
  output.vGlyphWaveBlend = 0.5 + 0.5 * sin(input.aGlyphInfo.z * ${WAVE.phase.toFixed(1)} + material.waveSeconds);
}`,
    },
    fragment: {
      material: `{
  albedo = mix(decodeColor(material.waveFrom.rgb), decodeColor(material.waveTo.rgb), input.vGlyphWaveBlend);
}`,
    },
  },
  gl: {
    vertex: {
      beforeTransform: `{
  position.y -= sin(material.waveSeconds * ${WAVE.speed.toFixed(1)} + aGlyphInfo.z * ${WAVE.phase.toFixed(1)}) * ${WAVE.amplitude.toFixed(1)};
}`,
      end: `{
  vGlyphWaveBlend = 0.5 + 0.5 * sin(aGlyphInfo.z * ${WAVE.phase.toFixed(1)} + material.waveSeconds);
}`,
    },
    fragment: {
      material: `{
  albedo = mix(decodeColor(material.waveFrom.rgb), decodeColor(material.waveTo.rgb), vGlyphWaveBlend);
}`,
    },
  },
};

async function start(signal: AbortSignal) {
  const app = new Application();
  await app.init({
    canvas,
    width: layout.width,
    height: layout.height,
    resolution: window.devicePixelRatio,
    preference: backend,
    antialias: false,
    autoStart: false,
    background: palette.canvas,
    preserveDrawingBuffer: true,
  });
  signal.addEventListener('abort', () => app.destroy());
  // The canvas keeps the size its stylesheet gives it; PixiJS only owns the backing store.
  canvas.style.width = '';
  canvas.style.height = '';

  // 2D below the 3D views: panel backgrounds, and the selection and caret of the editing panel.
  const backdrop = new Graphics();
  for (const panel of layout.panels) backdrop.rect(panel.x, panel.y, panel.width, panel.height);
  backdrop.fill(palette.panel);
  const marks = new Graphics();
  app.stage.addChild(backdrop, marks);

  // A view over the whole page whose camera makes one world unit one layout pixel, with +Y up.
  const page = new View3D({ width: layout.width, height: layout.height, background: null, toneMapping: 'none' });
  page.camera.useOrthographic(layout.width / 2, 0.1, 10);
  page.camera.position.set(layout.width / 2, -layout.height / 2, 1);
  app.stage.addChild(page);
  const sheet = new Container3D();
  page.root.addChild(sheet);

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
  function face(font: FontKey, format: FormatKey): Pixi3DFontSelection {
    const found = (fonts as Partial<Record<FontKey, Partial<Record<FormatKey, Pixi3DFontSelection>>>>)[font]?.[format];
    if (found === undefined) throw new Error(`The tour bakes no ${format} face for ${font}`);
    return found;
  }

  await glyph.init();
  const handle = glyph.handle('feature-tour:pixi3d', definePixi3DConfig());
  const waveHandle = glyph.handle('feature-tour:pixi3d:wave', definePixi3DConfig({ glyphInfo: true }));
  signal.addEventListener('abort', () => {
    handle.dispose();
    waveHandle.dispose();
  });
  await Promise.all(faces.map((font) => font.load()));

  // Text draws unlit, in the colours it was given. Without a material it is lit like any other PBR surface.
  const unlit = new Pixi3DTextMaterial({
    shared: true,
    nativeRecords: true,
    create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
  });
  const waveMaterial = new Pixi3DTextMaterial({
    extraBits: [waveBit],
    data: {
      waveSeconds: 0,
      waveFrom: rgba(WAVE.from),
      waveTo: rgba(WAVE.to),
    },
    create: ({ bits }) => new FlatMaterial({ alphaMode: 'blend', doubleSided: true, fog: false, extraBits: bits }),
  });

  const panels = new Map(layout.panels.map((panel) => [panel.id, panel]));
  const body = (id: PanelId): Rect => {
    const panel = panels.get(id);
    if (panel === undefined) throw new Error(`The tour has no ${id} panel`);
    return panel.body;
  };
  let pixelRatio = window.devicePixelRatio;
  const texts = new Map<string, PlacedText>();
  const nodes = new Set<Pixi3DText>();
  /** Creates a text whose paragraph box starts at a page position and registers it under its key. */
  function place<Selection extends Pixi3DFontSelection>(
    key: string,
    x: number,
    y: number,
    options: Omit<Pixi3DTextOptions<Selection>, 'material' | 'rasterPixelRatio'>,
  ): Pixi3DText<Selection> {
    const text = handle.createText({ ...options, material: unlit, rasterPixelRatio: pixelRatio });
    text.position.set(x, -y, 0);
    sheet.addChild(text);
    texts.set(key, { text, x, y });
    nodes.add(text);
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

  // Spans change style and typeface inside one paragraph, and decorations follow the text they belong to.
  const rich = body('rich');
  const richText = txt`Spans change ${span({ color: palette.amber })`colour`}, ${span({ fontSize: 24 })`size`} and ${span({ letterSpacing: 3, opacity: 0.55 })`spacing`} inside one paragraph. A span can be ${span({ color: palette.green, decoration: { underline: true } })`underlined`} or ${span({ color: palette.red, decoration: { lineThrough: true } })`struck through`}.`;
  place('rich/body', rich.x, rich.y, {
    font: fonts.sans.slug,
    text: richText,
    style: { fontSize: 15, color: palette.ink },
    constraints: { width: { mode: 'exact', size: rich.width } },
  });
  // A drop cap is the paragraph's first letter at the size its span gives it, set beside the opening lines.
  place('rich/cap', rich.x, rich.y + 112, {
    font: fonts.sans.slug,
    text: txt`${span({ fontSize: 46, color: palette.amber })`D`}rop caps come from the same paragraph: the first letter keeps the size and colour of its span, and the lines beside it are shortened to make room. Below the cap the lines return to the full width of the box.`,
    style: { fontSize: 12.5, color: palette.ink },
    layout: { dropCap: { lines: 3, marginInline: 4 } },
    constraints: { width: { mode: 'exact', size: rich.width } },
  });

  // One region the size of the panel body, with a disc cut out of it.
  const flow = body('flow');
  const disc: TextFlowPoint[] = Array.from({ length: 32 }, (_, index) => {
    const turn = (index / 32) * Math.PI * 2;
    return [FLOW_DISC.x + Math.cos(turn) * FLOW_DISC.radius, FLOW_DISC.y + Math.sin(turn) * FLOW_DISC.radius];
  });
  place('flow/body', flow.x, flow.y, {
    font: fonts.sans.msdf,
    text: FLOW_ESSAY,
    style: { fontSize: 11, color: palette.ink },
    layout: { overflow: 'clip' },
    flow: {
      regions: [
        {
          key: 'body',
          shape: { kind: 'rectangle', bounds: [0, 0, BODY.width, BODY.height] },
          exclusions: [{ key: 'disc', shape: { kind: 'polygon', vertices: disc }, wrapSide: 'both', marginInline: 4 }],
        },
      ],
    },
  });

  // The moving labels live in a second view with a perspective camera, placed over their panel: text is an ordinary
  // node of a 3D scene. At the panel's plane one world unit is still one layout pixel.
  const motion = body('motion');
  const stage3d = new View3D({ width: motion.width, height: motion.height, background: null, toneMapping: 'none' });
  stage3d.position.set(motion.x, motion.y);
  const fov = 40;
  stage3d.camera.usePerspective(fov, 10, 4000);
  stage3d.camera.position.set(
    motion.width / 2,
    -motion.height / 2,
    motion.height / 2 / Math.tan((fov * Math.PI) / 360),
  );
  app.stage.addChild(stage3d);
  const labels = Array.from({ length: MOTION_LABELS }, (_, index) => {
    const label = motionLabel(index);
    const text = handle.createText({
      font: face('sans', label.format),
      text: label.text,
      style: label.style,
      layout: { wrap: 'none' },
      material: unlit,
      rasterPixelRatio: pixelRatio,
    });
    stage3d.root.addChild(text);
    nodes.add(text);
    return text;
  });

  const wave = body('glyphInfo');
  const waveText = waveHandle.createText({
    font: fonts.sans.msdf,
    text: WAVE_TEXT,
    style: { fontSize: WAVE.fontSize, color: palette.ink },
    layout: { wrap: 'none' },
    material: waveMaterial,
    rasterPixelRatio: pixelRatio,
  });
  waveText.position.set(wave.x + WAVE.x, -(wave.y + WAVE.y), 0);
  sheet.addChild(waveText);
  nodes.add(waveText);
  texts.set('glyphInfo/wave', { text: waveText, x: wave.x + WAVE.x, y: wave.y + WAVE.y });

  /** Sets every animation to a time, lays out what changed, and redraws the marks of the editor. */
  function setTime(time: number): void {
    waveMaterial.update({ waveSeconds: time });
    reflow.constraints = { width: { mode: 'exact', size: reflowWidth(time) } };
    counter.text = counterText(time);
    // Moving a text is a node transform: its glyphs are not shaped or laid out again.
    for (const [index, label] of labels.entries()) {
      const pose = motionPose(index, time);
      label.position.set(pose.x, -pose.y, 0);
      label.rotation.set(0, pose.angle, -pose.angle * 0.5);
      texts.set(`motion/${String(index)}`, { text: label, x: motion.x + pose.x, y: motion.y + pose.y });
    }
    glyph.shape();

    // The caret and selection are read after shaping, in the field's own coordinates.
    const geometry = editor.geometry();
    marks.clear();
    for (const box of geometry.selection) marks.rect(editing.x + box.x, editing.y + box.y, box.width, box.height);
    if (geometry.selection.length !== 0) marks.fill(palette.selection);
    marks
      .rect(editing.x + geometry.caret.x - 1, editing.y + geometry.caret.y, 2, geometry.caret.height)
      .fill(palette.caret);
  }

  function draw(): void {
    app.render();
  }

  /** Matches the backing store to the canvas's CSS size and rasterizes Bitmap strikes for the pixels it now has. */
  function resize(): void {
    const ratio = (canvas.getBoundingClientRect().width * window.devicePixelRatio) / layout.width;
    if (ratio <= 0 || ratio === pixelRatio) return;
    pixelRatio = ratio;
    app.renderer.resize(layout.width, layout.height, ratio);
    canvas.style.width = '';
    canvas.style.height = '';
    for (const text of nodes) text.rasterPixelRatio = ratio;
  }

  let playing = true;
  let frameRequest = 0;
  const origin = performance.now();
  function frame(now: number): void {
    if (signal.aborted || !playing) return;
    setTime((now - origin) / 1000);
    draw();
    status.textContent = `${app.renderer.name} · ${String(texts.size)} texts · ${String(layout.panels.length)} panels`;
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

  setTime(0);
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  signal.addEventListener('abort', () => observer.disconnect());
  frameRequest = requestAnimationFrame(frame);

  return {
    app,
    layout,
    editor,
    richText: richText.text,
    setTime,
    draw,
    pause,
    text(key: string): PlacedText {
      const placed = texts.get(key);
      if (placed === undefined) throw new Error(`The tour has no text ${key}`);
      return placed;
    },
  };
}
