import '@pmndrs/glyph-feature-tour-shared/style.css';

import { glyph } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { GlyphErrorBoundary, GlyphProvider } from '@pmndrs/glyph/react';
import { pageFrustum, palette, requestedBackend } from '@pmndrs/glyph-feature-tour-shared';
import { Canvas } from '@react-three/fiber';
import { StrictMode, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PAGE_OUTPUT, displayColor, pageTextMaterial } from '@pmndrs/glyph-feature-tour-shared/three';

import { Tour, layout } from './tour.js';

/** `?backend=webgl` draws through Three's WebGL2 backend; the default is WebGPU where the browser has it. */
const forceWebGL = requestedBackend() === 'webgl';

// Two handles: the page's, whose texts are written for display, and one whose config also publishes `glyphInfo`
// for the per-glyph panel.
await glyph.init();
const handle = glyph.handle('feature-tour:r3f', defineThreeConfig({ material: pageTextMaterial }));
const background = displayColor(palette.canvas);
const waveHandle = glyph.handle('feature-tour:r3f:wave', defineThreeConfig({ glyphInfo: true }));

function App() {
  const [status, setStatus] = useState('Loading fonts…');
  return (
    <main>
      <header>
        <h1>Glyph feature tour: React Three Fiber</h1>
        <output id="status">{status}</output>
      </header>
      <div className="stage" style={{ aspectRatio: `${String(layout.width)} / ${String(layout.height)}` }}>
        <Canvas
          camera={pageFrustum(layout)}
          fallback={<p>WebGPU or WebGL2 is required.</p>}
          orthographic
          renderer={{ antialias: false, forceWebGL, ...PAGE_OUTPUT }}
        >
          <color attach="background" args={[background]} />
          <GlyphErrorBoundary
            fallback={null}
            onError={(error) => setStatus(error instanceof Error ? error.message : String(error))}
          >
            <Suspense fallback={null}>
              <GlyphProvider handle={handle}>
                <Tour onStatus={setStatus} waveHandle={waveHandle} />
              </GlyphProvider>
            </Suspense>
          </GlyphErrorBoundary>
        </Canvas>
      </div>
      <footer>
        Click the caret panel and type; arrows move, Shift extends the selection, a double click selects a word.
      </footer>
    </main>
  );
}

const root = createRoot(document.querySelector('#root')!);
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
import.meta.hot?.dispose(() => {
  root.unmount();
  waveHandle.dispose();
  handle.dispose();
});
