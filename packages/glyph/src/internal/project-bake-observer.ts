import type { NodeFontBakeReport, ProjectBakeOptions } from '../node/bake.js';

/**
 * Called with each font's report as `bakeProject()` finishes writing that font. A project bake that fails part-way
 * throws, and its report with it; the CLI still has to say what it wrote, so it registers a listener for the options
 * object it passes. The bridge is package-private: a caller of the published `bakeProject()` cannot reach it.
 */
export const projectBakeObservers: WeakMap<ProjectBakeOptions, (font: NodeFontBakeReport) => void> = new WeakMap();
