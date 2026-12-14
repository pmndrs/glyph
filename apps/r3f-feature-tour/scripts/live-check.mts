/* @workflow {
  "name": "r3f:tour:live-check",
  "summary": "Verify every feature-tour panel's layout facts and drawn pixels through React Three Fiber on WebGPU and WebGL2.",
  "requirements": "Workspace dependencies, built Glyph, project Chromium with WebGPU and WebGL2.",
  "writes": "Vite cache and stdout"
} */
import { runLiveCheck } from '../../feature-tour-shared/scripts/run-live-check.mts';

await runLiveCheck(
  ['webgpu', 'webgl'].map((backend) => ({
    path: `/?backend=${backend}`,
    marker: `r3f-feature-tour-live-ok ${backend}`,
  })),
);
