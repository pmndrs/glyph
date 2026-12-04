// What the frustum culling page (`frustum-culling-proof.ts`) reports to its driver script.
/** One on-screen state rendered with Glyph's automatic culling and with every frustum test answering "inside". */
export interface ParityCase {
  readonly name: string;
  readonly litChannels: number;
  readonly unculledCalls: number;
  readonly culledCalls: number;
  readonly culledDraws: number;
}

export interface TimingSample {
  readonly culling: boolean;
  readonly publishMs: number;
  readonly renderMs: number;
  readonly gpuMs: number | null;
  readonly calls: number;
}

export interface TimingWorkload {
  readonly name: string;
  readonly labels: number;
  readonly onScreenLabels: number;
  readonly samples: readonly TimingSample[];
}

/** A caller material that displaces its glyphs, declared three ways. */
export interface MaterialCullingReport {
  /** With no declared padding the displaced glyphs are culled with their source quads. */
  readonly undeclaredPops: boolean;
  /** Pixel-identical cases with the maximum displacement declared as `boundsPadding`. */
  readonly paddedCases: number;
  /** Channels culling changed with half the displacement declared (the negative control; nonzero). */
  readonly undersizedPaddingChannels: number;
  /** A `frustumCulled: false` material's draws are never culled. */
  readonly neverCulled: boolean;
}

/** Draw calls submitted with every label off screen once one object sets `frustumCulled = false`. */
export interface OptOutReport {
  readonly memberCalls: number;
  readonly standaloneCalls: number;
  readonly groupCalls: number;
  readonly glyphsCalls: number;
}

/** The R3F lifecycle lane: every case rendered through R3F's frame loop with culling on and off. */
export interface R3fLifecycleReport {
  readonly backend: 'webgpu' | 'webgl2';
  readonly cases: readonly ParityCase[];
  /** Unmounting the canvas disposed the renderer R3F created before the same Glyph root mounted on a fresh one. */
  readonly rendererDisposed: boolean;
  /** The unmounted canvas restored the Glyph root's `onInvalidate` to what it found. */
  readonly rootReleased: boolean;
}

/**
 * How a cost lane renders: Glyph's default culling; every frustum test answering "inside" before it reads a bound
 * (the draws as they rendered before culling existed); `frustumCulled = false` on every enclosing TextGroup or Text; or
 * every label drawn with a `defineTextMaterial(…, { frustumCulled: false })` material.
 */
export type CostLane = 'on' | 'unculled' | 'group-opt-out' | 'material-opt-out';

/** One frame of a cost workload: CPU time of publication (`updateMatrixWorld`) and of `render`, and its draws. */
export interface CostSample {
  readonly round: number;
  readonly publishMs: number;
  readonly renderMs: number;
  readonly gpuMs: number | null;
  readonly calls: number;
}

export interface CostCell {
  readonly scene: string;
  readonly lane: CostLane;
  readonly workload: string;
  readonly samples: readonly CostSample[];
}

/** Channels that differ from the default-culling frame of the same scene, per opt-out lane (all zero). */
export interface CostParity {
  readonly scene: string;
  readonly litChannels: number;
  readonly changedChannels: Readonly<Record<CostLane, number>>;
}

export interface FrustumCullingCostReport {
  readonly backend: 'webgpu' | 'webgl2';
  readonly transformMode: 'indexed' | 'direct';
  readonly crossOriginIsolated: boolean;
  readonly labels: number;
  readonly rounds: number;
  readonly cells: readonly CostCell[];
  readonly parity: readonly CostParity[];
}

/**
 * One change proved identical with culling on and off, then rendered once more with every surviving draw given the
 * bound it had before the change: the channels that differ from the unculled frame are what a draw that wrongly kept
 * its measurement would have dropped. `required` cases fail the run at zero.
 */
export interface StaleBoundControl {
  readonly name: string;
  readonly staleChannels: number;
  readonly required: boolean;
}

export interface FrustumCullingReport {
  readonly backend: 'webgpu' | 'webgl2';
  readonly transformMode: 'indexed' | 'direct';
  readonly threeRevision: string;
  readonly cases: readonly ParityCase[];
  readonly negativeControlDetected: boolean;
  readonly staleBounds: readonly StaleBoundControl[];
  readonly materialCulling: MaterialCullingReport;
  readonly optOut: OptOutReport;
  readonly r3fLifecycle: R3fLifecycleReport;
  readonly timings: readonly TimingWorkload[];
}
