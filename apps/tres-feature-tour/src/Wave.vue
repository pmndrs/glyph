<script setup lang="ts">
import { useMsdf } from '@pmndrs/glyph/vue/msdf';
import { waveSpec } from '@pmndrs/glyph-feature-tour-shared';
import sansUrl from '@pmndrs/glyph-feature-tour-shared/assets/inter-latin.font.glb?url';
import { computed, watchEffect } from 'vue';

import SpecText from './SpecText.vue';
import { wave, type Fonts } from './tour.js';

/** The per-glyph panel. It is mounted under its own provider, so its font comes from that handle. */
const props = defineProps<{ ratio: number; seconds: number }>();
const emit = defineEmits<{ error: [error: unknown] }>();

const { font, ready } = useMsdf(sansUrl);
ready.catch((error: unknown) => emit('error', error));
const fonts = computed<Fonts | undefined>(() =>
  font.value === undefined ? undefined : { sans: { msdf: font.value } },
);
watchEffect(() => {
  wave.seconds.value = props.seconds;
});
</script>

<template>
  <SpecText v-if="fonts !== undefined" :fonts="fonts" :material="wave.material" :ratio="ratio" :spec="waveSpec" />
</template>
