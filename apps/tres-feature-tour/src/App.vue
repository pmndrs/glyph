<script setup lang="ts">
import type { ThreeHandle } from '@pmndrs/glyph/three';
import { GlyphProvider } from '@pmndrs/glyph/vue';
import { requestedBackend } from '@pmndrs/glyph-feature-tour-shared';
import { PAGE_OUTPUT } from '@pmndrs/glyph-feature-tour-shared/three';
import { TresCanvas, type TresRendererSetupContext } from '@tresjs/core';
import { WebGPURenderer } from 'three/webgpu';
import { ref, toValue } from 'vue';

import Tour from './Tour.vue';
import { layout } from './tour.js';

defineProps<{
  /** The page's handle: its texts are written for display. */
  handle: ThreeHandle;
  /** A handle whose config also publishes `glyphInfo`, for the per-glyph panel. */
  waveHandle: ThreeHandle;
}>();

const status = ref('Loading fonts…');
const report = (error: unknown): void => {
  status.value = error instanceof Error ? error.message : String(error);
};

/** `?backend=webgl` draws through Three's WebGL2 backend; the default is WebGPU where the browser has it. */
const forceWebGL = requestedBackend() === 'webgl';
function createRenderer(context: TresRendererSetupContext): WebGPURenderer {
  return new WebGPURenderer({ antialias: false, canvas: toValue(context.canvas), forceWebGL });
}
</script>

<template>
  <main>
    <header>
      <h1>Glyph feature tour: TresJS</h1>
      <p id="status" role="status">{{ status }}</p>
    </header>
    <div class="stage" :style="{ aspectRatio: `${layout.width} / ${layout.height}` }">
      <!-- TresCanvas sets tone mapping (ACES by default) and the output colour space itself, after the factory. -->
      <TresCanvas v-bind="PAGE_OUTPUT" :renderer="createRenderer" render-mode="always" @error="report">
        <GlyphProvider :handle="handle">
          <Tour :wave-handle="waveHandle" @error="report" @status="(value: string) => (status = value)" />
        </GlyphProvider>
      </TresCanvas>
    </div>
    <footer>
      Click the caret panel and type; arrows move, Shift extends the selection, a double click selects a word.
    </footer>
  </main>
</template>
