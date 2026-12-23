import type { View3D } from '@pixi/3d';
import type { Pixi3DText } from '@pmndrs/glyph/pixi3d';
import type { Application } from 'pixi.js';

/** Live state the browser probe reads. */
export const helloWorld: { app: Application | null; view: View3D | null; text: Pixi3DText<string> | null } = {
  app: null,
  view: null,
  text: null,
};
export const publishView = (view: View3D | null): void => {
  helloWorld.view = view;
};
export const publishText = (text: Pixi3DText<string> | null): void => {
  helloWorld.text = text;
};
