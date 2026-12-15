import { extensions, ExtensionType, type System } from 'pixi.js';

import { glyph } from '../../glyph.js';

/** Whether a PixiJS 3D root was left needing a publication since the last one this module ran. */
let pending = false;
let queued = false;
let publishing = false;

/**
 * @internal A PixiJS 3D root needs a publication. It is published by the next render of any PixiJS renderer created
 * after this entry was imported, so a change made in a ticker callback draws in the frame that follows it, and
 * otherwise at the end of the task that changed it, so a renderer this module could not join still draws the text.
 */
export function requestPublication(): void {
  pending = true;
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    publishPending();
  });
}

/**
 * Publishes when a root asked for it and does nothing otherwise. After an explicit `glyph.shape()` the one call this
 * makes finds no dirty root. A failure is reported uncaught, once: a throw from a render or a ticker listener would end
 * the application's frame loop, and the refused text already draws nothing.
 */
function publishPending(): void {
  if (!pending || publishing) return;
  pending = false;
  publishing = true;
  try {
    glyph.shape();
  } catch (error) {
    if (typeof reportError === 'function') reportError(error);
    else
      queueMicrotask(() => {
        throw error;
      });
  } finally {
    publishing = false;
  }
}

/** Publishes dirty PixiJS 3D text at the start of every `renderer.render()`, ahead of each view's scene update. */
class GlyphPublicationSystem implements System {
  static readonly extension = {
    type: [ExtensionType.WebGLSystem, ExtensionType.WebGPUSystem],
    name: 'glyphText',
  } as const;

  prerender(): void {
    publishPending();
  }

  destroy(): void {}
}

// Registered on import: PixiJS builds a renderer's systems when the renderer is created.
extensions.add(GlyphPublicationSystem);
