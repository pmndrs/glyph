<script setup lang="ts">
import type { ThreeHandle } from '@pmndrs/glyph/three';
import { GlyphProvider, TextGroup } from '@pmndrs/glyph/vue';
import { useBitmap } from '@pmndrs/glyph/vue/bitmap';
import { useMsdf } from '@pmndrs/glyph/vue/msdf';
import { useSlug } from '@pmndrs/glyph/vue/slug';
import {
  DEPTH,
  MOTION_LABELS,
  bindEditorInput,
  controlledText,
  createEditor,
  editorMarks,
  fieldSpec,
  flowSpec,
  labelRotation,
  liveSpecs,
  motionSpec,
  pageFrustum,
  palette,
  panelBody,
  plainSpecs,
  planeOver,
  richSpecs,
  specOrigin,
  textCount,
  type Rect,
} from '@pmndrs/glyph-feature-tour-shared';
import arabicUrl from '@pmndrs/glyph-feature-tour-shared/assets/amiri-arabic.font.glb?url';
import sansUrl from '@pmndrs/glyph-feature-tour-shared/assets/inter-latin.font.glb?url';
import devanagariUrl from '@pmndrs/glyph-feature-tour-shared/assets/noto-sans-devanagari.font.glb?url';
import { displayColor } from '@pmndrs/glyph-feature-tour-shared/three';
import { isMesh, useLoop, useTres } from '@tresjs/core';
import { MeshBasicNodeMaterial, type Mesh } from 'three/webgpu';
import { computed, nextTick, onScopeDispose, ref } from 'vue';

import SpecText from './SpecText.vue';
import Wave from './Wave.vue';
import { publish } from './inspect.js';
import { layout, registry, type Fonts } from './tour.js';

/** A handle whose config publishes `glyphInfo`, for the per-glyph panel. */
defineProps<{ waveHandle: ThreeHandle }>();
const emit = defineEmits<{ status: [status: string]; error: [error: unknown] }>();

// One baked file per face. Inter carries all three raster formats; the other faces are Slug outlines.
const loaders = {
  bitmap: useBitmap(sansUrl, { strikes: [32] }),
  msdf: useMsdf(sansUrl),
  slug: useSlug(sansUrl),
  arabic: useSlug(arabicUrl),
  devanagari: useSlug(devanagariUrl),
};
for (const loader of Object.values(loaders)) loader.ready.catch((error: unknown) => emit('error', error));
/** Every face, once all of them have loaded. */
const fonts = computed<Fonts | undefined>(() => {
  const bitmap = loaders.bitmap.font.value;
  const msdf = loaders.msdf.font.value;
  const slug = loaders.slug.font.value;
  const arabic = loaders.arabic.font.value;
  const devanagari = loaders.devanagari.font.value;
  if (
    bitmap === undefined ||
    msdf === undefined ||
    slug === undefined ||
    arabic === undefined ||
    devanagari === undefined
  ) {
    return undefined;
  }
  return { sans: { bitmap, msdf, slug }, arabic: { slug: arabic }, devanagari: { slug: devanagari } };
});

const { sizes, renderer, scene, camera } = useTres();
const loop = useLoop();
const frustum = pageFrustum(layout);
const plain = plainSpecs(layout);

/** Set by the live check: the clock stops and the backing store is one pixel per layout unit. */
const held = ref(false);
// Bitmap strikes are chosen for the pixels the canvas has, not for its layout units.
const ratio = computed(() => (held.value ? 1 : (sizes.width.value * sizes.pixelRatio.value) / layout.width || 1));

// Every animation is a function of this one time.
const seconds = ref(0);
const started = performance.now();
const live = computed(() => liveSpecs(seconds.value));
const labels = computed(() => Array.from({ length: MOTION_LABELS }, (_, index) => motionSpec(index, seconds.value)));

// The field's string is Vue state. The editor asks the mounted Text where carets and words are, and an edit renders
// the new string into it with the next flush.
const field = ref(fieldSpec.text);
const editor = createEditor(
  controlledText(
    () => registry.text(fieldSpec.key).text,
    (start, end, insert) => {
      field.value = field.value.slice(0, start) + insert + field.value.slice(end);
    },
  ),
);

const fill = (color: string): MeshBasicNodeMaterial => {
  const material = new MeshBasicNodeMaterial({ color: displayColor(color) });
  onScopeDispose(() => material.dispose());
  return material;
};
const background = displayColor(palette.canvas);
const panelMaterial = fill(palette.panel);
const selectionMaterial = fill(palette.selection);
const caretMaterial = fill(palette.caret);

/** The most rectangles a selection in the editing field is drawn with: one per line it covers. */
const SELECTION_RECTS = 8;
const selection: (Mesh | undefined)[] = [];
let caret: Mesh | undefined;
const bindSelection = (index: number, instance: unknown): void => {
  selection[index] = isMesh(instance) ? instance : undefined;
};
const bindCaret = (instance: unknown): void => {
  caret = isMesh(instance) ? instance : undefined;
};
/** Shows a plane over a rectangle of the page, or hides it when there is none. */
function place(mesh: Mesh | undefined, rect: Rect | undefined, depth: number): void {
  if (mesh === undefined) return;
  mesh.visible = rect !== undefined;
  if (rect === undefined) return;
  const { position, scale } = planeOver(rect, depth);
  mesh.position.set(...position);
  mesh.scale.set(...scale);
}
let mounted = false;
/**
 * The selection and the caret are planes behind the text. Where they are is read from the text's layout, so they
 * are placed before each frame, after Vue has flushed, and not rendered from state.
 */
function placeMarks(): void {
  if (!mounted) return;
  const marks = editorMarks(editor, specOrigin(layout, fieldSpec));
  place(caret, marks.caret, DEPTH.caret);
  for (let index = 0; index < SELECTION_RECTS; index += 1) {
    place(selection[index], marks.selection[index], DEPTH.selection);
  }
}

loop.onBeforeRender(() => {
  if (!held.value) seconds.value = (performance.now() - started) / 1000;
  placeMarks();
});

const canvas = renderer.domElement;
canvas.tabIndex = 0;
const input = new AbortController();
onScopeDispose(() => input.abort());
bindEditorInput(canvas, editor, panelBody(layout, fieldSpec.panel), layout.width, input.signal);

void registry.filled(textCount(layout)).then(() => {
  if (input.signal.aborted) return;
  mounted = true;
  // Read once text is drawn: Three replaces the backend during init when the browser has no WebGPU.
  const backend = 'backend' in renderer && 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl';
  emit('status', `${backend} · ${String(registry.size)} texts · ${String(layout.panels.length)} panels`);
  publish({
    layout,
    canvas,
    backend,
    editor,
    richText: richSpecs.body.text,
    text: registry.text,
    hold() {
      held.value = true;
      loop.stop();
    },
    async frame(time) {
      seconds.value = time;
      await nextTick();
      // Tres sizes the renderer from the canvas's parent whenever that changes; a held frame is drawn at the layout's.
      if (canvas.width !== layout.width || canvas.height !== layout.height) {
        renderer.setPixelRatio(1);
        renderer.setSize(layout.width, layout.height, false);
      }
      placeMarks();
      if (camera.value === undefined) throw new Error('The tour has no camera');
      renderer.render(scene.value, camera.value);
    },
  });
});
</script>

<template>
  <TresOrthographicCamera
    :args="[frustum.left, frustum.right, frustum.top, frustum.bottom, frustum.near, frustum.far]"
    :position="frustum.position"
  />
  <TresColor attach="background" :args="[background.r, background.g, background.b]" />
  <TresMesh
    v-for="panel in layout.panels"
    :key="panel.id"
    :material="panelMaterial"
    v-bind="planeOver(panel, DEPTH.panel)"
  >
    <TresPlaneGeometry />
  </TresMesh>
  <TresMesh
    v-for="index in SELECTION_RECTS"
    :key="index"
    :ref="(instance: unknown) => bindSelection(index - 1, instance)"
    :material="selectionMaterial"
    :visible="false"
  >
    <TresPlaneGeometry />
  </TresMesh>
  <TresMesh :ref="bindCaret" :material="caretMaterial" :visible="false">
    <TresPlaneGeometry />
  </TresMesh>

  <template v-if="fonts !== undefined">
    <SpecText v-for="spec in plain" :key="spec.key" :fonts="fonts" :ratio="ratio" :spec="spec" />
    <SpecText :fonts="fonts" :ratio="ratio" :spec="fieldSpec" :text="field" />
    <SpecText :fonts="fonts" :ratio="ratio" :spec="live.reflow" />
    <SpecText :fonts="fonts" :ratio="ratio" :spec="live.counter" />
    <!-- A TextGroup lets its labels share draws. Moving one is a transform: it is not shaped or laid out again. -->
    <TextGroup>
      <SpecText
        v-for="spec in labels"
        :key="spec.key"
        :fonts="fonts"
        :ratio="ratio"
        :rotation="labelRotation(spec.angle)"
        :spec="spec"
      />
    </TextGroup>
    <SpecText :fonts="fonts" :ratio="ratio" :segments="richSpecs.body.segments" :spec="richSpecs.body" />
    <SpecText :fonts="fonts" :ratio="ratio" :segments="richSpecs.cap.segments" :spec="richSpecs.cap" />
    <SpecText :flow="flowSpec.flow" :fonts="fonts" :ratio="ratio" :spec="flowSpec" />
  </template>
  <GlyphProvider :handle="waveHandle">
    <Wave :ratio="ratio" :seconds="seconds" @error="(error: unknown) => emit('error', error)" />
  </GlyphProvider>
</template>
