<script setup lang="ts">
import type { RasterFormatMetadata, TextFlow } from '@pmndrs/glyph';
import type { ThreeTextMaterial } from '@pmndrs/glyph/three';
import { Text, type VueTextInstance } from '@pmndrs/glyph/vue';
import {
  pagePosition,
  pickFont,
  specLayout,
  specOrigin,
  type Segment,
  type TextSpec,
} from '@pmndrs/glyph-feature-tour-shared';
import { computed, shallowRef, watchEffect } from 'vue';

import { layout, registry, type Fonts } from './tour.js';

/** One text of the tour: the spec's font, style and layout as `Text` props, placed and registered under its key. */
const props = defineProps<{
  spec: TextSpec;
  fonts: Fonts;
  ratio: number;
  /** The text, when it is state and not the spec's own string. */
  text?: string;
  /** The text as runs: each styled run is a nested `Text`. */
  segments?: readonly Segment[];
  flow?: TextFlow;
  material?: ThreeTextMaterial;
  rotation?: [x: number, y: number, z: number];
}>();

const at = computed(() => specOrigin(layout, props.spec));
const options = computed(() => ({
  ...specLayout(props.spec),
  ...(props.flow === undefined ? {} : { flow: props.flow }),
  ...(props.material === undefined ? {} : { material: props.material }),
  ...(props.rotation === undefined ? {} : { rotation: props.rotation }),
}));

// A shallow ref keeps the Three object raw: it carries private fields a reactive proxy cannot reach.
const mounted = shallowRef<VueTextInstance<RasterFormatMetadata> | null>(null);
watchEffect((onCleanup) => {
  const text = mounted.value?.instance;
  if (text === undefined) return;
  const { key } = props.spec;
  registry.set(key, { text, ...at.value });
  onCleanup(() => registry.delete(key));
});
</script>

<template>
  <Text
    ref="mounted"
    v-bind="options"
    :font="pickFont(fonts, spec)"
    :position="pagePosition(at)"
    :raster-pixel-ratio="ratio"
    :text-style="spec.style"
  >
    <template v-if="segments === undefined">{{ text ?? spec.text }}</template>
    <template v-else>
      <template v-for="(segment, index) in segments" :key="index">
        <template v-if="typeof segment === 'string'">{{ segment }}</template>
        <Text v-else :text-style="segment.style">{{ segment.text }}</Text>
      </template>
    </template>
  </Text>
</template>
