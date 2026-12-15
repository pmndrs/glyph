/* @workflow { "name": "benchmark:script-tests", "summary": "Run the Node tests for the archive proof, archive loader, editorial pixel proof and browser import support used by benchmark workflows.", "requirements": "Built runtime packages and project Chromium.", "writes": "stdout" } */
import { isMainModule, run } from './support/command-cli.mts';

export const benchmarkScriptTests = [
  'scripts/archive-dist-proof.test.mts',
  'scripts/archive-benchmark-loader.test.mts',
  'scripts/editorial-pixel-proof.test.mts',
  'scripts/browser-import-library.test.mts',
] as const;

if (isMainModule(import.meta.url)) {
  run(process.execPath, ['--test', ...benchmarkScriptTests]).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
