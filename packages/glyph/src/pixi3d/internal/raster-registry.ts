/** Raster formats that a module of their own brings to every config made after it was imported. */
import type { PortableResource } from '../../index.js';
import type { createRasterCodecProgram } from '../../config/raster.js';
import type { GlyphRecord, PageDraw, SpanLanes } from './mesh.js';

/** What a format's draws are built from. */
export interface RecordSource {
  records(lanes: SpanLanes, recordIndex: number, recordCount: number): Map<PageDraw, GlyphRecord[]>;
  dispose(): void;
}

export interface RasterRegistration {
  compile(options: Parameters<typeof createRasterCodecProgram>[1]): ReturnType<typeof createRasterCodecProgram>;
  createResource(payload: PortableResource): RecordSource;
}

export const rasterRegistry: Map<string, RasterRegistration> = new Map();
