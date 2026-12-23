/* @workflow {
  "name": "pixi3d:react-hello:dev",
  "summary": "Open the PixiJS 3D React hello-world development server.",
  "requirements": "Workspace dependencies and built Glyph Wasm artifacts.",
  "writes": "Vite cache"
} */
import { createServer } from 'vite';
const server = await createServer();
await server.listen();
server.printUrls();
