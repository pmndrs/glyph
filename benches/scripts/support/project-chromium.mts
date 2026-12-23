import { chromium, type Browser, type LaunchOptions } from 'playwright';

export const chromiumExecutablePathEnvironmentVariable = 'PMNDRS_GLYPH_CHROMIUM_EXECUTABLE_PATH';

type ProjectChromiumLaunchOptions = Omit<LaunchOptions, 'executablePath'>;

/**
 * Headless WebGPU. `softwareGpu` pins both backends to SwiftShader: Chromium documents the SwANGLE flags in
 * docs/gpu/swiftshader.md, and --use-webgpu-adapter=swiftshader selects Dawn's fallback adapter (Chromium commit
 * 80eb7960c9f238670b58fc68b87d6a59af5c1241).
 */
export function webGpuArguments(softwareGpu: boolean): string[] {
  return [
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-webgpu',
    ...(softwareGpu
      ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-webgpu-adapter=swiftshader']
      : []),
  ];
}

export function projectChromiumLaunchOptions(
  options: ProjectChromiumLaunchOptions,
  environment: NodeJS.ProcessEnv = process.env,
): LaunchOptions {
  const executablePath = environment[chromiumExecutablePathEnvironmentVariable];
  if (executablePath === undefined) return options;
  if (executablePath.trim().length === 0) {
    throw new Error(`${chromiumExecutablePathEnvironmentVariable} must name an executable`);
  }
  return { ...options, executablePath };
}

export async function launchProjectChromium(options: ProjectChromiumLaunchOptions): Promise<Browser> {
  const launchOptions = projectChromiumLaunchOptions(options);
  const browser = await chromium.launch(launchOptions);
  const source =
    launchOptions.executablePath === undefined ? 'Playwright-managed executable' : launchOptions.executablePath;
  process.stderr.write(`[chromium] ${browser.version()} via ${source}\n`);
  return browser;
}
