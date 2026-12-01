import { GlyphProvider } from '@pmndrs/glyph/react';
import { Canvas, useFrame, useThree } from '@react-three/fiber/webgpu';
import { StrictMode, Suspense, lazy, use, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AgXToneMapping } from 'three/webgpu';

import { landingHandle } from './handle';
import { live } from './look';
import { Overlay } from './overlay';
import { Scene } from './scene';
import './styles.css';

/**
 * Exposure is a renderer field rather than a node, so it is driven from inside
 * the canvas where the renderer is reachable.
 */
function Exposure() {
  const renderer = useThree((state) => state.renderer);
  useFrame(() => {
    renderer.toneMappingExposure = live.exposure;
  });

  // Reachable from the console in development so draw calls and frame cost can
  // be measured rather than guessed at.
  if (import.meta.env.DEV) {
    (globalThis as unknown as { __renderer: unknown }).__renderer = renderer;
  }
  return null;
}

// Dev overlays: leva, the look panel, and the space-bar toggle. `import.meta.env.DEV`
// is a build-time constant, so production folds this to `null`, the `import()`
// never runs, and leva stays out of the bundle entirely. It has to be reached
// this way rather than by a guarded static import — leva builds its stitches
// theme at module scope, which defeats tree-shaking.
const DevOverlays = import.meta.env.DEV ? lazy(() => import('./dev/panel')) : null;

/** The page's own handle keeps its font and renderer resources page-local. */
function LandingGlyph({ children }: { children: ReactNode }) {
  return <GlyphProvider handle={use(landingHandle())}>{children}</GlyphProvider>;
}

/**
 * Clamped on purpose. Left alone this canvas backs a 3064x3224 buffer, and the
 * post chain allocates several full-size float targets over it — measured at
 * 732 MB of texture. The mark is a smooth curve and the chorus is a native
 * strike, so neither is buying much from the extra samples, and the bloom is a
 * blur besides.
 */
const MAX_DENSITY = 1.5;
/** Below this the chorus, a native strike, stops reading as type. */
const MIN_DENSITY = 0.75;
/** A frame the display can show at 60 Hz, with a little room. */
const FRAME_BUDGET_MS = 1000 / 60 + 3;
const WINDOW_FRAMES = 30;
/** Frames ignored at the start, while fonts load and pipelines compile. */
const WARM_UP_FRAMES = 90;
/** Frames ignored after the density changes, while the post chain reallocates its targets. */
const SETTLE_FRAMES = 20;

/**
 * The frame is bound by pixels, and how many a browser can shade in a frame
 * differs by an order of magnitude: the post chain that Chromium runs at 80
 * frames a second on a 4K buffer, WebKit runs at 12 on the same GPU. So the
 * density is not fixed. When two windows of frames in a row run over the
 * display's budget, the canvas is given the density at which the same work
 * would fit, cost being proportional to pixels. It only ever goes down, with
 * one exception: when lowering did not shorten the frames, the frames were
 * never bound by pixels, and the density is put back once and left alone. It
 * therefore comes to rest: at a density that fits, at the floor, or where it
 * started.
 */
function DensityGovernor({ density, lower }: { density: number; lower: (density: number) => void }) {
  const frames = useRef({ count: -WARM_UP_FRAMES, elapsed: 0, over: 0 });
  /** The density and frame time the last lowering started from, until a window fits; and whether to stop for good. */
  const attempt = useRef<{ density: number; mean: number } | undefined>(undefined);
  const stopped = useRef(false);
  useFrame((_, delta) => {
    const window = frames.current;
    if (stopped.current) return;
    // A frame this long is a hidden tab or a compile, not the cost of drawing.
    if (delta > 0.25) {
      window.count = -SETTLE_FRAMES;
      window.elapsed = 0;
      window.over = 0;
      return;
    }
    window.count += 1;
    if (window.count <= 0) return;
    window.elapsed += delta * 1000;
    if (window.count < WINDOW_FRAMES) return;
    const mean = window.elapsed / window.count;
    window.count = 0;
    window.elapsed = 0;
    window.over = mean > FRAME_BUDGET_MS ? window.over + 1 : 0;
    if (window.over === 0) attempt.current = undefined;
    if (window.over < 2) return;
    // Frames that are no shorter at fewer pixels are not bound by pixels: the display refreshes slower than 60 Hz,
    // or the browser is holding the page to 30 in a low power mode. Lowering again would only resize the canvas
    // every second on the way to the floor, so the density that was given up is put back and the governor stops.
    const tried = attempt.current;
    if (tried !== undefined && mean > tried.mean * 0.85) {
      stopped.current = true;
      lower(tried.density);
      return;
    }
    if (density <= MIN_DENSITY) return;
    window.count = -SETTLE_FRAMES;
    window.over = 0;
    attempt.current = { density, mean };
    lower(Math.max(MIN_DENSITY, density * Math.sqrt(FRAME_BUDGET_MS / mean) * 0.95));
  });
  return null;
}

function Stage() {
  const [density, setDensity] = useState(() => Math.min(Math.max(window.devicePixelRatio, 1), MAX_DENSITY));
  return (
    <div className="stage">
      {DevOverlays !== null && (
        <Suspense fallback={null}>
          <DevOverlays />
        </Suspense>
      )}
      <Canvas
        camera={{ far: 100, fov: 32, near: 0.1, position: [0, 0, 6] }}
        dpr={density}
        fallback={<div className="fallback">WebGPU or WebGL2 is required to render the mark.</div>}
        // AgX rather than ACES: the mark's specular is meant to roll off like
        // film instead of clipping to a flat white.
        renderer={{ toneMapping: AgXToneMapping }}
      >
        <color args={['#07080b']} attach="background" />
        <Exposure />
        <DensityGovernor density={density} lower={setDensity} />
        <Suspense fallback={null}>
          <LandingGlyph>
            <Scene />
          </LandingGlyph>
        </Suspense>
      </Canvas>
      <Overlay />
    </div>
  );
}

const root = document.querySelector('#root')!;
createRoot(root).render(
  <StrictMode>
    <Stage />
  </StrictMode>,
);
