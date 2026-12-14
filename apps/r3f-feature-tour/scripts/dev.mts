/* @workflow {
  "name": "r3f:tour:dev",
  "summary": "Open the React Three Fiber feature tour development server.",
  "requirements": "Workspace dependencies and built Glyph Wasm artifacts.",
  "writes": "Vite cache"
} */
import { createServer } from 'vite';
const server = await createServer();
await server.listen();
server.printUrls();
