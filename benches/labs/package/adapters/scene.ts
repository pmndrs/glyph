import type { Consumer, GlyphFont } from './consumer.ts';

/** One label an application renders: everything an adapter turns into a retained Text. */
export interface Label {
  readonly key: number;
  readonly text: string;
  readonly fontSize: number;
  readonly width: number;
  /** Render the first word as a nested inline span with its own color. */
  readonly formatted?: boolean;
  /** The label's y position; only the TypeGPU position workload moves it. */
  readonly y?: number;
}

/** The public measurement the checks read; every supported version returns at least these fields. */
export interface LabelMeasure {
  readonly glyphCount: number;
  readonly lineCount: number;
  readonly width: number;
  readonly height: number;
}

/** The part of a retained Three Text the checks read. */
export interface RetainedText {
  measure(): LabelMeasure;
  commitState(): { readonly status: string; readonly revision?: number };
}

export interface SceneObservation {
  /** Retained texts the adapter holds for mounted labels. */
  readonly texts: number;
  /** Glyph instances in the realized Three scene; TypeGPU has no scene to count. */
  readonly drawnGlyphs: number | undefined;
}

/** A mounted scene of labels driven through one adapter's public entry, and committed one frame at a time. */
export interface AdapterScene {
  /** Applies the desired labels through the framework, then publishes one frame. */
  render(labels: readonly Label[]): Promise<void>;
  measure(key: number): LabelMeasure;
  /**
   * Advances when the label's latest change is published: the Three Text's committed revision, or the TypeGPU
   * renderer's publication count. `NaN` while a Three Text has not committed.
   */
  published(key: number): number;
  /** Label components the framework has rendered (React and Vue), or label updates applied (TypeGPU). */
  readonly renders: number;
  observe(): SceneObservation;
  unmount(): Promise<void>;
}

export interface Adapter<Scene extends AdapterScene = AdapterScene> {
  readonly consumer: Consumer;
  mount(font: GlyphFont, labels: readonly Label[]): Promise<Scene>;
}

export function labelSet(count: number, overrides: Partial<Omit<Label, 'key'>> = {}): Label[] {
  return Array.from({ length: count }, (_, key) => ({
    key,
    text: `label ${String(key).padStart(4, '0')}`,
    fontSize: 16,
    width: 160,
    ...overrides,
  }));
}

/** Rebuilds every label object, so a framework receives fresh but equal props. */
export function freshLabels(labels: readonly Label[]): Label[] {
  return labels.map((label) => ({ ...label }));
}

export function replaceLabel(labels: readonly Label[], key: number, change: Partial<Omit<Label, 'key'>>): Label[] {
  return labels.map((label) => (label.key === key ? { ...label, ...change } : label));
}

/** Counts glyph instances in a realized Three scene by the public `isMesh` and instanced-geometry flags. */
export function drawnGlyphs(scene: {
  traverse(visit: (object: { isMesh?: boolean; geometry?: unknown }) => void): void;
}): number {
  let glyphs = 0;
  scene.traverse((object) => {
    if (object.isMesh !== true) return;
    const geometry = object.geometry as { isInstancedBufferGeometry?: boolean; instanceCount?: number };
    if (geometry.isInstancedBufferGeometry === true) glyphs += geometry.instanceCount ?? 0;
  });
  return glyphs;
}

/** What a Three frame does to a scene: compute matrices (Glyph prepares and publishes there), then the render hooks. */
export function publishThreeFrame(scene: {
  updateMatrixWorld(force?: boolean): void;
  onBeforeRender(...parameters: never[]): void;
  onAfterRender(...parameters: never[]): void;
}): void {
  scene.updateMatrixWorld(true);
  scene.onBeforeRender();
  scene.onAfterRender();
}

/** The committed revision of a Three Text, or `NaN` until it commits. */
export function committedRevision(text: RetainedText): number {
  const state = text.commitState();
  return state.status === 'committed' && state.revision !== undefined ? state.revision : Number.NaN;
}
