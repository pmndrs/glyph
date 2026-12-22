<script setup lang="ts">
import { Text, TextGroup, type VueTextInstance } from '@pmndrs/glyph/vue';
import { useBitmap } from '@pmndrs/glyph/vue/bitmap';
import { useMsdf } from '@pmndrs/glyph/vue/msdf';
import { useSlug } from '@pmndrs/glyph/vue/slug';
import type { RasterFormatMetadata } from '@pmndrs/glyph';
import { defineTextMaterial } from '@pmndrs/glyph/three';
import { useTres } from '@tresjs/core';
import { float, fract, fwidth, mix, screenUV, smoothstep, time, uniform, uv, vec2 } from 'three/tsl';
import { Color, MeshBasicNodeMaterial, Vector3 } from 'three/webgpu';
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';

import iconFontUrl from '../../r3f-hello-world/assets/font-awesome-world.font.glb?url';
import latinFontUrl from '../../r3f-hello-world/assets/inter-latin.font.glb?url';
import Backdrop from './Backdrop.vue';
import { COLORS, RASTER_FORMATS, WORLD_ICON, helloWorld, type RasterFormatName } from './inspect.js';

const props = defineProps<{ format: RasterFormatName; message: string }>();
const emit = defineEmits<{ error: [error: unknown]; 'update:format': [format: RasterFormatName] }>();

const { sizes, scene } = useTres();
helloWorld.scene = scene.value;

const bitmapOptions = { strikes: [32] } as const;
const latin = {
  bitmap: useBitmap(latinFontUrl, bitmapOptions),
  msdf: useMsdf(latinFontUrl),
  slug: useSlug(latinFontUrl),
} as const;
const icons = {
  bitmap: useBitmap(iconFontUrl, bitmapOptions),
  msdf: useMsdf(iconFontUrl),
  slug: useSlug(iconFontUrl),
} as const;
for (const loader of [...Object.values(latin), ...Object.values(icons)]) {
  loader.ready.catch((error: unknown) => emit('error', error));
}

const activeFont = computed(() => latin[props.format].font.value);
const activeIcon = computed(() => icons[props.format].font.value);
const labelFont = computed(() => latin.slug.font.value);
const width = computed(() => sizes.width.value);
const height = computed(() => sizes.height.value);

// At this distance the camera shows exactly `height` world units at z = 0, so one unit is one CSS pixel.
const CAMERA_FOV = 45;
const cameraDistance = computed(() => height.value / 2 / Math.tan((CAMERA_FOV / 2) * (Math.PI / 180)));
const cameraPosition = computed(() => new Vector3(0, 0, cameraDistance.value));

// `useTemplateRef` returns a deep-readonly proxy; Three objects carry private fields and must stay raw.
const hello = shallowRef<VueTextInstance<RasterFormatMetadata> | null>(null);
helloWorld.hello = () => hello.value?.instance;

const labelGap = 128;
const labelWidth = 112;
const labelHeight = 44;
const labelX = (index: number): number => (index - (RASTER_FORMATS.length - 1) / 2) * labelGap;

// Each button is a mesh that takes the pointer, under a label in the shared TextGroup.
const hovered = ref<RasterFormatName | undefined>();
const pills = RASTER_FORMATS.map(() => {
  const material = new MeshBasicNodeMaterial({ alphaTest: 0.001, transparent: true });
  const point = uv().sub(0.5).mul(vec2(labelWidth, labelHeight));
  const straight = point.x.abs().sub((labelWidth - labelHeight) / 2);
  const distance = vec2(straight.max(0), point.y)
    .length()
    .sub(labelHeight / 2);
  const edge = fwidth(distance);
  material.opacityNode = float(0.92).mul(float(1).sub(smoothstep(edge.negate(), edge, distance)));
  return material;
});
watch(
  [() => props.format, hovered],
  () => {
    for (const [index, candidate] of RASTER_FORMATS.entries()) {
      const background = candidate === props.format ? '#1a3a56' : candidate === hovered.value ? '#172536' : '#101621';
      pills[index]!.color.set(background);
    }
    document.body.style.cursor = hovered.value === undefined ? 'default' : 'pointer';
  },
  { immediate: true },
);
onScopeDispose(() => {
  for (const pill of pills) pill.dispose();
});

// Composes over the format's canonical shader: position and coverage stay canonical, only the color changes. A band
// of the active accent sweeps across the glyphs; brightening would clamp on the near-white greeting and show nothing.
// `screenUV` is fragment-stage, so the sweep needs no varying from the technique's vertex path.
const accentUniform = uniform(new Color(COLORS[props.format]));
watch(
  () => props.format,
  (format) => accentUniform.value.set(COLORS[format]),
);
const shimmer = defineTextMaterial((context) => {
  const material = context.createDefaultMaterial();
  if (context.kind !== 'glyph') return material;
  // One band per 1.25 screen widths, about a third of the screen wide, crossing the text every ~3 seconds.
  const phase = fract(screenUV.x.mul(0.8).sub(time.mul(0.3)));
  const band = float(1).sub(smoothstep(0, 0.16, phase.sub(0.5).abs()));
  material.colorNode = mix(context.shader.color, accentUniform, band);
  return material;
});
</script>

<template>
  <!-- Without a position Tres moves the camera to (3, 3, 3). -->
  <TresPerspectiveCamera :fov="CAMERA_FOV" :near="1" :far="cameraDistance * 2" :position="cameraPosition" />
  <Backdrop :accent="COLORS[format]" :width="width" :height="height" :camera-distance="cameraDistance" />
  <Text
    v-if="activeFont !== undefined && activeIcon !== undefined"
    ref="hello"
    :key="format"
    :name="`font-${format}`"
    :font="activeFont"
    :material="shimmer"
    :constraints="{ width: { mode: 'exact', size: width } }"
    :layout="{ align: 'center', wrap: 'none' }"
    :position="[-width / 2, 32, 0]"
    :text-style="{ color: '#f4f7ff', fontSize: 64, lineHeight: 1 }"
    @error="(error: unknown) => emit('error', error)"
  >
    {{ message }} <Text :font="activeIcon" :text-style="{ color: COLORS[format] }">{{ WORLD_ICON }}</Text>
  </Text>
  <TresGroup name="format-buttons" :position="[0, height / 2 - 48, -1]">
    <TresMesh
      v-for="(candidate, index) in RASTER_FORMATS"
      :key="candidate"
      :material="pills[index]!"
      :position="[labelX(index), 0, 0]"
      @click="emit('update:format', candidate)"
      @pointerenter="hovered = candidate"
      @pointerleave="hovered = undefined"
    >
      <TresPlaneGeometry :args="[labelWidth, labelHeight]" />
    </TresMesh>
  </TresGroup>
  <TextGroup v-if="labelFont !== undefined" name="format-labels" :position="[0, height / 2 - 48, 0]">
    <Text
      v-for="(candidate, index) in RASTER_FORMATS"
      :key="candidate"
      :font="labelFont"
      :material="shimmer"
      :constraints="{ width: { mode: 'exact', size: labelWidth } }"
      :layout="{ align: 'center', wrap: 'none' }"
      :position="[labelX(index) - labelWidth / 2, labelHeight / 2, 0]"
      :text-style="{ color: COLORS[candidate], fontSize: 16, letterSpacing: 0.8, lineHeight: labelHeight / 16 }"
    >
      {{ candidate.toUpperCase() }}
    </Text>
  </TextGroup>
</template>
