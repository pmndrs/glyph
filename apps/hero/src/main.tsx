import './styles.css';

import { installCopy } from './hud/copy';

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
    const { mount } = await import('./mount');
    mount(document.getElementById('root')!);
  } catch (error) {
    page.heroState = 'failed';
    console.error(error);
  }
}
