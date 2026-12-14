// What the PixiJS 3D parity page (`pixi3d-parity-proof.ts`) reports to its driver script.
export type Pixi3DBackend = 'webgpu' | 'webgl';

export interface Pixi3DParityCapture {
  readonly width: number;
  readonly height: number;
  /** Base64 RGBA rows, top first, drawn by `@pmndrs/glyph/pixi3d`. */
  readonly pixi: string;
  /** The same scene drawn by Glyph's Three renderer on WebGPU at the same camera. */
  readonly three: string;
  /** Mesh3D children the Pixi renderer published for the scene. */
  readonly meshes: number;
}

/** What drawing one scene costs through PixiJS 3D, for `--cost`. */
export interface Pixi3DParityCost {
  readonly texts: number;
  readonly meshes: number;
  /** GPU draw calls one frame issues, counting each draw a replayed WebGPU render bundle holds. */
  readonly draws: number;
  /** Median milliseconds of one whole `app.render()` call including the GPU's completion of it. */
  readonly frameMs: number;
}

/** What a check the page judges by itself, with no Three reference, found. */
export interface Pixi3DParityCheck {
  /** What was measured, one line each. */
  readonly facts: readonly string[];
  /** Every way the check failed; empty when it holds. */
  readonly failures: readonly string[];
}

export interface Pixi3DParityProof {
  readonly backend: Pixi3DBackend;
  readonly scenes: readonly string[];
  /** Checks of PixiJS 3D behaviour that Three has no counterpart frame for. */
  readonly checks: readonly string[];
  check(name: string): Promise<Pixi3DParityCheck>;
  capture(scene: string): Promise<Pixi3DParityCapture>;
  /** Mounts a scene, draws `frames` frames of it unchanged and reports their cost. `offscreen` moves the camera off every text. */
  cost(scene: string, frames: number, offscreen: boolean): Promise<Pixi3DParityCost>;
  /** RGBA rows to a PNG file, both base64; the pixels are opaque, so the encoding is exact. */
  toPng(rgba: string, width: number, height: number): Promise<string>;
}

declare global {
  interface Window {
    pixi3dParity: Promise<Pixi3DParityProof>;
  }
}
