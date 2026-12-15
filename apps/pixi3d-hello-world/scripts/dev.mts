/* @workflow {
  "name": "pixi3d:hello:dev",
  "summary": "Open the PixiJS 3D hello-world development server.",
  "requirements": "Workspace dependencies and built Glyph Wasm artifacts.",
  "writes": "Vite cache"
} */
import { createServer } from 'vite';
const server = await createServer();
await server.listen();
server.printUrls();
