import type { Font, TextFlow, bitmap, msdf, slug } from '@pmndrs/glyph';
import { GlyphProvider, Text, TextGroup, useBitmap, useMsdf, useSlug, type R3fTextChild } from '@pmndrs/glyph/react';
import type { ThreeHandle, ThreeTextMaterial } from '@pmndrs/glyph/three';
import {
  DEPTH,
  MOTION_LABELS,
  bindEditorInput,
  controlledText,
  createEditor,
  createRegistry,
  editorMarks,
  fieldSpec,
  flowSpec,
  labelRotation,
  layoutTour,
  liveSpecs,
  motionSpec,
  pagePosition,
  palette,
  panelBody,
  pickFont,
  plainSpecs,
  planeOver,
  richSpecs,
  specLayout,
  specOrigin,
  textCount,
  waveSpec,
  type Editor,
  type FontTable,
  type Rect,
  type Segment,
  type TextSpec,
} from '@pmndrs/glyph-feature-tour-shared';
import arabicUrl from '@pmndrs/glyph-feature-tour-shared/assets/amiri-arabic.font.glb?url';
import sansUrl from '@pmndrs/glyph-feature-tour-shared/assets/inter-latin.font.glb?url';
import devanagariUrl from '@pmndrs/glyph-feature-tour-shared/assets/noto-sans-devanagari.font.glb?url';
import { createWaveMaterial, displayColor } from '@pmndrs/glyph-feature-tour-shared/three';
import { advance, flushSync, useFrame, useThree } from '@react-three/fiber';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Mesh } from 'three/webgpu';

import { publish } from './inspect.js';

/** React and Three draw every panel: spans, decorations and flow regions are all props of `Text`. */
export const layout = layoutTour(['spans', 'decorations', 'flow']);

type TourFont = Font<typeof bitmap | typeof msdf | typeof slug>;
type Fonts = FontTable<TourFont>;

const BITMAP = { strikes: [32] } as const;
/** The most rectangles a selection in the editing field is drawn with: one per line it covers. */
const SELECTION_RECTS = 8;
const registry = createRegistry();
const wave = createWaveMaterial();
const fills = {
  panel: displayColor(palette.panel),
  selection: displayColor(palette.selection),
  caret: displayColor(palette.caret),
};
const started = performance.now();

interface TourProps {
  readonly onStatus: (status: string) => void;
  /** A handle whose config publishes `glyphInfo`, for the per-glyph panel. */
  readonly waveHandle: ThreeHandle;
}

export function Tour({ onStatus, waveHandle }: TourProps) {
  // One baked file per face. Inter carries all three raster formats; the other faces are Slug outlines.
  const fonts: Fonts = {
    sans: { bitmap: useBitmap(sansUrl, BITMAP), msdf: useMsdf(sansUrl), slug: useSlug(sansUrl) },
    arabic: { slug: useSlug(arabicUrl) },
    devanagari: { slug: useSlug(devanagariUrl) },
  };
  // Bitmap strikes are chosen for the pixels the canvas has, not for its layout units.
  const ratio = useThree((state) => (state.size.width * state.viewport.dpr) / layout.width);
  const get = useThree((state) => state.get);

  // Every animation is a function of this one time.
  const [seconds, setSeconds] = useState(0);
  const playing = useRef(true);
  useFrame(() => {
    if (playing.current) setSeconds((performance.now() - started) / 1000);
  });

  // The field's string is React state. The editor asks the mounted Text where carets and words are, and an edit
  // renders the new string into it before the editor reads it again.
  const [field, setField] = useState(fieldSpec.text);
  const [editor] = useState(() =>
    createEditor(
      controlledText(
        () => registry.text(fieldSpec.key).text,
        (start, end, insert) => flushSync(() => setField((text) => text.slice(0, start) + insert + text.slice(end))),
      ),
    ),
  );

  useLayoutEffect(() => {
    const { renderer } = get();
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    const input = new AbortController();
    bindEditorInput(canvas, editor, panelBody(layout, fieldSpec.panel), layout.width, input.signal);
    void registry.filled(textCount(layout)).then(() => {
      if (input.signal.aborted) return;
      // Read once text is drawn: Three replaces the backend during init when the browser has no WebGPU.
      const backend = 'backend' in renderer && 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl';
      onStatus(`${backend} · ${String(registry.size)} texts · ${String(layout.panels.length)} panels`);
      publish({
        layout,
        canvas,
        backend,
        editor,
        richText: richSpecs.body.text,
        text: registry.text,
        hold() {
          playing.current = false;
          const state = get();
          state.setFrameloop('never');
          state.setDpr(1);
          state.setSize(layout.width, layout.height);
        },
        frame(time) {
          flushSync(() => setSeconds(time));
          advance(performance.now(), true, get());
        },
      });
    });
    return () => input.abort();
  }, [editor, get, onStatus]);

  const live = liveSpecs(seconds);
  return (
    <>
      {layout.panels.map((panel) => (
        <mesh key={panel.id} {...planeOver(panel, DEPTH.panel)}>
          <planeGeometry />
          <meshBasicNodeMaterial color={fills.panel} />
        </mesh>
      ))}
      {plainSpecs(layout).map((spec) => (
        <SpecText fonts={fonts} key={spec.key} ratio={ratio} spec={spec} />
      ))}

      <EditorMarks editor={editor} />
      <SpecText fonts={fonts} ratio={ratio} spec={fieldSpec}>
        {field}
      </SpecText>

      <SpecText fonts={fonts} ratio={ratio} spec={live.reflow} />
      <SpecText fonts={fonts} ratio={ratio} spec={live.counter} />

      {/* A TextGroup lets its labels share draws. Moving one is a transform: it is not shaped or laid out again. */}
      <TextGroup>
        {Array.from({ length: MOTION_LABELS }, (_, index) => {
          const spec = motionSpec(index, seconds);
          return (
            <SpecText fonts={fonts} key={spec.key} ratio={ratio} rotation={labelRotation(spec.angle)} spec={spec} />
          );
        })}
      </TextGroup>

      <GlyphProvider handle={waveHandle}>
        <Wave ratio={ratio} seconds={seconds} />
      </GlyphProvider>

      <SpecText fonts={fonts} ratio={ratio} spec={richSpecs.body}>
        {runs(richSpecs.body.segments)}
      </SpecText>
      <SpecText fonts={fonts} ratio={ratio} spec={richSpecs.cap}>
        {runs(richSpecs.cap.segments)}
      </SpecText>

      <SpecText flow={flowSpec.flow} fonts={fonts} ratio={ratio} spec={flowSpec} />
    </>
  );
}

interface SpecTextProps {
  readonly spec: TextSpec;
  readonly fonts: Fonts;
  readonly ratio: number;
  /** The text, when it is not the spec's own string: state, or runs. */
  readonly children?: R3fTextChild<TourFont extends Font<infer Format> ? Format : never>;
  readonly flow?: TextFlow;
  readonly material?: ThreeTextMaterial;
  readonly rotation?: [x: number, y: number, z: number];
}

/** One text of the tour: the spec's font, style and layout as `Text` props, placed and registered under its key. */
function SpecText({ spec, fonts, ratio, children, flow, material, rotation }: SpecTextProps) {
  const at = specOrigin(layout, spec);
  return (
    <Text
      {...specLayout(spec)}
      {...(flow === undefined ? {} : { flow })}
      {...(material === undefined ? {} : { material })}
      {...(rotation === undefined ? {} : { rotation })}
      font={pickFont(fonts, spec)}
      position={pagePosition(at)}
      rasterPixelRatio={ratio}
      ref={(text) => {
        if (text === null) return undefined;
        registry.set(spec.key, { text, x: at.x, y: at.y });
        return () => registry.delete(spec.key);
      }}
      style={spec.style}
    >
      {children ?? spec.text}
    </Text>
  );
}

/** The runs of a rich text as `Text` children: a nested `Text` is an inline run that adds its style to the paragraph's. */
function runs(segments: readonly Segment[]) {
  return segments.map((segment) =>
    typeof segment === 'string' ? (
      segment
    ) : (
      <Text key={segment.text} style={segment.style}>
        {segment.text}
      </Text>
    ),
  );
}

/** The per-glyph panel. It is under its own provider, so its font comes from that handle. */
function Wave({ ratio, seconds }: { readonly ratio: number; readonly seconds: number }) {
  const fonts: Fonts = { sans: { msdf: useMsdf(sansUrl) } };
  useLayoutEffect(() => {
    wave.seconds.value = seconds;
  }, [seconds]);
  return <SpecText fonts={fonts} material={wave.material} ratio={ratio} spec={waveSpec} />;
}

/**
 * The selection and the caret of the editing field, as planes behind the text. Where they are is read from the
 * text's layout, so they are placed each frame, after React has committed, and not rendered from state.
 */
function EditorMarks({ editor }: { readonly editor: Editor }) {
  const caret = useRef<Mesh>(null);
  const selection = useRef<(Mesh | null)[]>([]);
  useFrame(() => {
    const marks = editorMarks(editor, specOrigin(layout, fieldSpec));
    const place = (mesh: Mesh | null | undefined, rect: Rect | undefined, depth: number): void => {
      if (mesh === null || mesh === undefined) return;
      mesh.visible = rect !== undefined;
      if (rect === undefined) return;
      const { position, scale } = planeOver(rect, depth);
      mesh.position.set(...position);
      mesh.scale.set(...scale);
    };
    place(caret.current, marks.caret, DEPTH.caret);
    for (let index = 0; index < SELECTION_RECTS; index += 1) {
      place(selection.current[index], marks.selection[index], DEPTH.selection);
    }
  });
  return (
    <>
      {Array.from({ length: SELECTION_RECTS }, (_, index) => (
        <mesh
          key={index}
          ref={(mesh) => {
            selection.current[index] = mesh;
          }}
          visible={false}
        >
          <planeGeometry />
          <meshBasicNodeMaterial color={fills.selection} />
        </mesh>
      ))}
      <mesh ref={caret} visible={false}>
        <planeGeometry />
        <meshBasicNodeMaterial color={fills.caret} />
      </mesh>
    </>
  );
}
