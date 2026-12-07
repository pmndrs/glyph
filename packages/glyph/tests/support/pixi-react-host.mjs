/**
 * Node host for `@pixi/react` lifecycle tests. happy-dom supplies the canvas a root is keyed by. The root's
 * Application is marked initialised without a renderer, which node cannot create, and gets a stopped Ticker that a
 * test steps by hand. Tests assert lifecycle accounting, never frames.
 */
import './pixi-react-resolve.mjs';

import { Window } from 'happy-dom';

const window = new Window({ width: 640, height: 480 });
for (const key of ['HTMLElement', 'HTMLCanvasElement', 'Element', 'Node', 'navigator']) {
  globalThis[key] ??= window[key];
}
globalThis.window ??= window;
globalThis.document ??= window.document;
globalThis.self ??= globalThis;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement } = await import('react');
const { Ticker } = await import('pixi.js');
const { View3D } = await import('@pixi/3d');
const { createRoot, extend } = await import('@pixi/react');
await import('@pixi/react/3d');

extend({ View3D });

/**
 * Mounts `children` under one `View3D` of a fresh root. `render` replaces them, `tick` runs one frame of the
 * Application's ticker, `settle` waits for a promise the tree suspended on, and `unmount` empties the root. With `initialised: false` the Application reports itself
 * initialising until `initialise`, which also renders `next`.
 */
export async function mountPixi(children, { initialised = true } = {}) {
  const canvas = window.document.createElement('canvas');
  const root = createRoot(canvas);
  const ticker = new Ticker();
  ticker.autoStart = false;
  ticker.stop();
  root.applicationState.app.ticker = ticker;
  root.applicationState.isInitialised = initialised;
  // A root that is neither initialised nor initialising starts `app.init()` on its next render.
  root.applicationState.isInitialising = !initialised;
  const render = (next) => act(() => root.render(next === null ? null : createElement('pixiView3D', null, next), {}));
  await render(children);
  return {
    stage: root.applicationState.app.stage,
    ticker,
    render,
    initialise(next) {
      root.applicationState.isInitialising = false;
      root.applicationState.isInitialised = true;
      return render(next);
    },
    tick: () => act(() => ticker.update()),
    // `act` returns once React is idle, which a suspended tree is: wait for what it suspended on, inside `act`.
    settle: (pending) =>
      act(async () => {
        await Promise.resolve(pending).catch(() => undefined);
      }),
    unmount: () => render(null),
  };
}
