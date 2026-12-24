import { buildRuntimePackages, isMainModule, runNodeScript } from './support/command-cli.mts';

export async function runBenchmarkBuild(options: { readonly runtimePackagesReady?: boolean } = {}): Promise<void> {
  if (!options.runtimePackagesReady) await buildRuntimePackages();
  await runNodeScript('node_modules/vite/bin/vite.js', ['build']);
  await runNodeScript('scripts/check-font-notices.mts');
}

if (isMainModule(import.meta.url)) {
  runBenchmarkBuild({ runtimePackagesReady: process.argv.includes('--runtime-packages-ready') }).catch(
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    },
  );
}
