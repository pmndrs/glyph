import type { ComponentType } from 'react';
import type { ToneMapping } from 'three/webgpu';

import type { GlyphInputStream } from './channel';

/**
 * Renderer settings one scene asks for. Every scene on a page is drawn by one renderer, so a scene never writes
 * to the renderer itself: it states what it needs here, and the root applies it to that scene's frames only.
 */
export class GlyphFrameSettings {
  #toneMapping: ToneMapping | undefined;

  /** `undefined` until the scene asks for one: the renderer's own tone mapping is used. */
  get toneMapping(): ToneMapping | undefined {
    return this.#toneMapping;
  }

  setToneMapping(toneMapping: ToneMapping): void {
    this.#toneMapping = toneMapping;
  }
}

export type GlyphSceneProps = {
  /** This scene's renderer settings; state them before the first frame, in a layout effect. */
  frame: GlyphFrameSettings;
  inputs: GlyphInputStream;
  onReady: () => void;
  scene: string;
};

export type ExplainerPageDefinition = Readonly<{
  fallback: ComponentType<GlyphSceneProps>;
  scenes: Readonly<Record<string, ComponentType<GlyphSceneProps>>>;
}>;

/** Define one page's scene table; its folder name becomes the loader key. */
export function defineExplainerPage(
  scenes: Readonly<Record<string, ComponentType<GlyphSceneProps>>>,
  fallback: ComponentType<GlyphSceneProps>,
): ExplainerPageDefinition {
  return Object.freeze({ fallback, scenes });
}
