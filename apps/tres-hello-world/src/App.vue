<script setup lang="ts">
import { TresCanvas, type TresRendererSetupContext } from '@tresjs/core';
import { NoToneMapping, WebGPURenderer } from 'three/webgpu';
import { ref, toValue } from 'vue';

import Scene from './Scene.vue';
import { helloWorld, type RasterFormatName } from './inspect.js';

const format = ref<RasterFormatName>('msdf');
const message = ref('Hello world');
const failure = ref<string | undefined>();
helloWorld.format = () => format.value;

function createRenderer(context: TresRendererSetupContext): WebGPURenderer {
  const renderer = new WebGPURenderer({ antialias: true, canvas: toValue(context.canvas) });
  renderer.toneMapping = NoToneMapping;
  helloWorld.renderer = renderer;
  return renderer;
}
</script>

<template>
  <input v-model="message" class="message" aria-label="Message" spellcheck="false" />
  <p v-if="failure !== undefined" class="fallback">{{ failure }}</p>
  <TresCanvas
    v-else
    :renderer="createRenderer"
    clear-color="#07090f"
    render-mode="always"
    window-size
    @error="(error: unknown) => (failure = String(error))"
  >
    <Scene v-model:format="format" :message="message" @error="(error: unknown) => (failure = String(error))" />
  </TresCanvas>
</template>
