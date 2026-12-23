/**
 * Compiles a fetched Wasm response, streaming it into the compiler when the engine accepts it, so compilation overlaps
 * the download and HTTP compression is decoded by the network stack. A streaming rejection falls back to buffered
 * compilation only for a readable response with a non-Wasm MIME type; other streaming errors propagate.
 */
export async function compileWasmResponse(response: Response): Promise<WebAssembly.Module> {
  if (typeof WebAssembly.compileStreaming === 'function') {
    try {
      return await WebAssembly.compileStreaming(response);
    } catch (error) {
      const readable = response.type === 'basic' || response.type === 'cors' || response.type === 'default';
      if (!readable || response.headers.get('Content-Type')?.toLowerCase() === 'application/wasm') throw error;
    }
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

/** Compiles a Wasm module this package ships: read from disk in Node, fetched anywhere else unless it was inlined. */
export async function loadPackagedWasm(url: URL, label: string): Promise<WebAssembly.Module> {
  if (url.protocol === 'file:' && typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
    const fileSystem = process.getBuiltinModule('node:fs') as typeof import('node:fs');
    return WebAssembly.compile(Uint8Array.from(fileSystem.readFileSync(url)));
  }
  // A bundler may inline a small module as a `data:` URL, which a policy such as `default-src 'self'` stops `fetch` from
  // reading.
  if (url.protocol === 'data:') {
    const binary = atob(url.pathname.slice(url.pathname.indexOf(',') + 1));
    return WebAssembly.compile(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${label} Wasm request failed with HTTP ${response.status}`);
  return compileWasmResponse(response);
}
