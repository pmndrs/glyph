/* @workflow {
  "name": "typegpu:tour:live-check",
  "summary": "Verify every feature-tour panel's layout facts and drawn pixels through the TypeGPU integration.",
  "requirements": "Workspace dependencies, built Glyph, project Chromium and WebGPU.",
  "writes": "Vite cache and stdout"
} */
import { runLiveCheck } from '../../feature-tour-shared/scripts/run-live-check.mts';

await runLiveCheck([{ path: '/', marker: 'typegpu-feature-tour-live-ok' }]);
