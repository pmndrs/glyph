// What the Three shader-library parity page (`three-shader-parity-proof.ts`) reports to its driver script.
export interface ThreeShaderCapture {
  readonly width: number;
  readonly height: number;
  /** Base64 RGBA rows of the scene drawn with `@pmndrs/glyph/three`. */
  readonly tsl: string;
  /** The same scene drawn with `@pmndrs/glyph/three/typegpu`. */
  readonly typegpu: string;
}

export interface ThreeShaderParityProof {
  readonly scenes: readonly string[];
  capture(scene: string): Promise<ThreeShaderCapture>;
  toPng(rgba: string, width: number, height: number): Promise<string>;
}

declare global {
  interface Window {
    threeShaderParity: Promise<ThreeShaderParityProof>;
  }
}
