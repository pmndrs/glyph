/* @workflow {
  "name": "typegpu:tour:dev",
  "summary": "Open the TypeGPU feature tour development server.",
  "requirements": "Workspace dependencies and built Glyph Wasm artifacts.",
  "writes": "Vite cache"
} */
import { createServer } from 'vite';
const server = await createServer();
await server.listen();
server.printUrls();
