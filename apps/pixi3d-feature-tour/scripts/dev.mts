/* @workflow {
  "name": "pixi3d:tour:dev",
  "summary": "Open the PixiJS 3D feature tour development server.",
  "requirements": "Workspace dependencies and built Glyph Wasm artifacts.",
  "writes": "Vite cache"
} */
import { createServer } from 'vite';
const server = await createServer();
await server.listen();
server.printUrls();
