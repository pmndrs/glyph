/** Raster formats that a module of their own brings to every config made after it was imported. */
import type { RasterCodecHostOptions } from '../../config/raster-host.js';
import type { CodecProgram, PortableResource } from '../../index.js';
import type { PipelineOptions, TypeGpuResource } from './pipeline.js';

export interface RasterRegistration {
  compile(options: RasterCodecHostOptions): CodecProgram;
  createResource(options: PipelineOptions, payload: PortableResource): TypeGpuResource;
}

export const rasterRegistry: Map<string, RasterRegistration> = new Map();
