import './styles.css';

import { installCopy } from './hud/copy';
import { measureDisplay } from './quality/display';

installCopy();
void start();

/**
 * The page is whole without the live piece: the still and the links are in the document. The piece itself, and
 * everything it is built with, is fetched only where it can be drawn, which is a browser that grants a WebGPU
 * adapter. Anywhere else the still stays, and says so.
 */
async function start(): Promise<void> {
  const page = document.documentElement.dataset;
  const adapter = 'gpu' in navigator ? await navigator.gpu.requestAdapter().catch(() => null) : null;

  if (adapter === null) {
    page.heroState = 'still';

    return;
  }

  try {
    // The display is timed while the piece downloads, so the measurement costs the visitor nothing. `?hz=` pins
    // it, for a browser with no display behind it.
    const pinned = Number(new URLSearchParams(location.search).get('hz'));
    const [{ mount }, displayMs] = await Promise.all([
      import('./mount'),
      pinned > 0 ? 1000 / pinned : measureDisplay(),
    ]);
    mount(document.getElementById('root')!, displayMs);
  } catch (error) {
    page.heroState = 'failed';
    console.error(error);
  }
}
