import type { RegisteredFont } from './font.js';
import type { FontHandle } from './identity.js';
import { getRegisteredFontData } from './internal/registered-font.js';
import {
  emptyGlyphOutlineView,
  requireGlyphOutlineStore,
  viewStoredGlyphOutline,
  type GlyphOutlineStore,
  type GlyphOutlineView,
} from './glyph-outline.js';
import { FontRegistry } from './loader.js';
import {
  copyIntoWasm,
  compileDefaultWasm,
  readModule,
  shaperStatusError,
  type ShaperExports,
  type ShaperModule,
} from './internal/text-shaper-module.js';

export type TextShaperWasmSource = BufferSource | WebAssembly.Module;

/** @internal Minimal registry contract required by the Wasm shaper. */
export interface RuntimeShaperFontRegistry {
  getByHandle(handle: FontHandle): RegisteredFont | undefined;
  _onFontDispose(listener: (font: RegisteredFont) => void): () => void;
}

export interface RuntimeShaperOptions {
  readonly registry?: RuntimeShaperFontRegistry;
  readonly wasm?: TextShaperWasmSource;
}

export interface RuntimeShaperMemoryReport {
  readonly fontCount: number;
  readonly retainedFontBytes: number;
  readonly shapePlanCount: number;
  readonly wasmMemoryBytes: number;
}

export interface RuntimeShaper {
  readonly registry: RuntimeShaperFontRegistry;
  registerFont(font: RegisteredFont): void;
  disposeFont(font: RegisteredFont): void;
  /** @internal Fills `target` with views over the outline its font decoded when it loaded. */
  glyphOutline(fontHandle: number, glyphId: number, target?: GlyphOutlineView): GlyphOutlineView;
  /** @internal The outlines the font behind `fontHandle` decoded when it loaded, if it was baked with them. */
  glyphOutlineStore(fontHandle: number): GlyphOutlineStore | undefined;
  memoryReport(): RuntimeShaperMemoryReport;
  dispose(): void;
}

/** @internal Shared direct-memory access for the retained text-engine host. */
export function runtimeShaperEngineExports(shaper: RuntimeShaper): ShaperExports {
  if (!(shaper instanceof RuntimeShaperImpl)) throw new TypeError('runtime shaper was not created by this package');
  shaper._assertEngineAccess();
  return shaper._engineExports();
}

/** @internal Lets an engine owner restate its registrations when a trap replaced the engine instance. */
export function onRuntimeShaperRestart(shaper: RuntimeShaper, listener: () => void): () => void {
  if (!(shaper instanceof RuntimeShaperImpl)) throw new TypeError('runtime shaper was not created by this package');
  return shaper._onRestart(listener);
}

/** @internal The restart that makes a trapped engine answer again, or `undefined` while it answers. */
export function recoverRuntimeShaper(shaper: RuntimeShaper): Promise<void> | undefined {
  if (!(shaper instanceof RuntimeShaperImpl)) throw new TypeError('runtime shaper was not created by this package');
  return shaper._recover();
}

/** @internal Tells the engine that the input which trapped it is withheld, so restarting for the next one is worth it. */
export function acceptRuntimeShaperTrapRefusal(shaper: RuntimeShaper): void {
  if (!(shaper instanceof RuntimeShaperImpl)) throw new TypeError('runtime shaper was not created by this package');
  shaper._trapRefused();
}

export async function createRuntimeShaper(options: RuntimeShaperOptions = {}): Promise<RuntimeShaper> {
  const source = options.wasm ?? (await compileDefaultWasm());
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  const instance = await WebAssembly.instantiate(module, {});
  const resolved = readModule(instance, module);
  return new RuntimeShaperImpl(options.registry ?? new FontRegistry(), resolved);
}

class RuntimeShaperImpl implements RuntimeShaper {
  readonly registry: RuntimeShaperFontRegistry;
  readonly #exports: ShaperExports;
  readonly #module: ShaperModule;
  readonly #registered = new Map<FontHandle, RegisteredFont | undefined>();
  readonly #unsubscribe: () => void;
  #disposed = false;

  constructor(registry: RuntimeShaperFontRegistry, module: ShaperModule) {
    this.registry = registry;
    this.#exports = module.exports;
    this.#module = module;
    this.#unsubscribe = registry._onFontDispose((font) => this.#disposeHandle(font.handle));
    // Fonts are the first registrations a fresh instance needs; every later owner refers to them by handle.
    module.onRestart(() => {
      for (const font of this.#registered.values()) if (font !== undefined) this.#registerInEngine(font);
    });
  }

  registerFont(font: RegisteredFont): void {
    this.#assertActive();
    if (this.registry.getByHandle(font.handle) !== font) {
      throw new TypeError("font is not active in this shaper's registry");
    }
    if (this.#registered.get(font.handle) === font) return;
    this.#registerInEngine(font);
    this.#registered.set(font.handle, font);
  }

  #registerInEngine(font: RegisteredFont): void {
    const data = getRegisteredFontData(font);
    this.#registerFontBytes(
      font.handle,
      data.shapingSfnt,
      data.glyphExtents,
      data.glyphExtentsAvailability,
      packDecorationMetrics(font.metrics.underlinePosition, font.metrics.underlineThickness),
      packDecorationMetrics(font.metrics.strikeoutPosition, font.metrics.strikeoutSize),
    );
  }

  #registerFontBytes(
    handle: FontHandle,
    shapingSfnt: Uint8Array,
    glyphExtents: Uint8Array,
    glyphExtentsAvailability: Uint8Array,
    underlinePacked: number,
    strikeoutPacked: number,
  ): void {
    let sfnt: { readonly pointer: number; readonly length: number } | undefined;
    let extents: { readonly pointer: number; readonly length: number } | undefined;
    let availability: { readonly pointer: number; readonly length: number } | undefined;
    try {
      sfnt = copyIntoWasm(this.#exports, shapingSfnt);
      extents = copyIntoWasm(this.#exports, glyphExtents);
      availability = copyIntoWasm(this.#exports, glyphExtentsAvailability);
      const status = this.#exports.registerFont(
        handle,
        sfnt.pointer,
        sfnt.length,
        extents.pointer,
        extents.length,
        availability.pointer,
        availability.length,
        underlinePacked,
        strikeoutPacked,
      );
      if (status !== 0) throw shaperStatusError(status, 'register font');
    } finally {
      if (availability !== undefined) {
        this.#exports.deallocate(availability.pointer, availability.length);
      }
      if (extents !== undefined) this.#exports.deallocate(extents.pointer, extents.length);
      if (sfnt !== undefined) this.#exports.deallocate(sfnt.pointer, sfnt.length);
    }
  }

  disposeFont(font: RegisteredFont): void {
    this.#assertActive();
    if (this.#registered.get(font.handle) === font) this.#disposeHandle(font.handle);
  }

  glyphOutlineStore(fontHandle: number): GlyphOutlineStore | undefined {
    this.#assertActive();
    const font = this.registry.getByHandle(fontHandle as FontHandle);
    return font === undefined ? undefined : getRegisteredFontData(font).glyphOutlines;
  }

  glyphOutline(fontHandle: number, glyphId: number, target?: GlyphOutlineView): GlyphOutlineView {
    this.#assertActive();
    const font = this.registry.getByHandle(fontHandle as FontHandle);
    if (font === undefined) throw new Error(`the font of glyph ${glyphId} has been disposed`);
    return viewStoredGlyphOutline(
      requireGlyphOutlineStore(getRegisteredFontData(font).glyphOutlines),
      fontHandle,
      glyphId,
      target ?? emptyGlyphOutlineView(fontHandle, glyphId),
    );
  }

  memoryReport(): RuntimeShaperMemoryReport {
    this.#assertActive();
    return {
      fontCount: this.#exports.fontCount(),
      retainedFontBytes: this.#exports.retainedFontBytes(),
      shapePlanCount: this.#exports.shapePlanCount(),
      wasmMemoryBytes: this.#exports.memory.buffer.byteLength,
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#unsubscribe();
    for (const handle of [...this.#registered.keys()]) this.#disposeHandle(handle);
    this.#disposed = true;
  }

  /** @internal */
  _engineExports(): ShaperExports {
    return this.#exports;
  }

  /** @internal Runs `listener` on a fresh engine instance after a trap, once the fonts are registered again. */
  _onRestart(listener: () => void): () => void {
    return this.#module.onRestart(listener);
  }

  /** @internal */
  _recover(): Promise<void> | undefined {
    return this.#module.recover();
  }

  /** @internal */
  _trapRefused(): void {
    this.#module.trapRefused();
  }

  /** @internal */
  _assertEngineAccess(): void {
    this.#assertActive();
  }

  #disposeHandle(handle: FontHandle): void {
    if (!this.#registered.has(handle)) return;
    const status = this.#exports.disposeFont(handle);
    if (status !== 0 && status !== 5) throw shaperStatusError(status, 'dispose font');
    this.#registered.delete(handle);
  }

  #assertActive(): void {
    if (this.#disposed) throw new Error('runtime shaper is disposed');
  }
}

/** Packs a decoration metric pair as `(position << 16) | value`, both i16 bit patterns, matching the Wasm ABI. */
function packDecorationMetrics(position: number, value: number): number {
  return (((position & 0xffff) << 16) | (value & 0xffff)) >>> 0;
}
