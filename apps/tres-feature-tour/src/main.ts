import '@pmndrs/glyph-feature-tour-shared/style.css';

import { glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { pageTextMaterial } from '@pmndrs/glyph-feature-tour-shared/three';
import { createApp } from 'vue';

import App from './App.vue';

// Two handles: the page's, whose texts are written for display, and one whose config also publishes `glyphInfo`
// for the per-glyph panel.
await glyph.init();
const handle = glyph.handle('feature-tour:tres', defineThreeConfig({ material: pageTextMaterial }));
const waveHandle = glyph.handle('feature-tour:tres:wave', defineThreeConfig({ glyphInfo: true }));

const app = createApp(App, { handle, waveHandle });
app.mount('#app');

import.meta.hot?.dispose(() => {
  app.unmount();
  waveHandle.dispose();
  handle.dispose();
});
