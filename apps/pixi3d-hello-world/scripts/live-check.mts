/* @workflow {
  "name": "pixi3d:hello:live-check",
  "summary": "Verify the PixiJS 3D hello world's glyphs, draws and pixels for every raster format on WebGPU and WebGL2.",
  "requirements": "Workspace dependencies, built Glyph, project Chromium with WebGPU and WebGL2.",
  "writes": "Vite cache and stdout"
} */
import { execFileSync, spawn } from 'node:child_process';

execFileSync('pnpm', ['build'], { stdio: 'inherit' });
for (const backend of ['webgpu', 'webgl']) {
  const child = spawn(
    'pnpm',
    [
      'exec',
      'vitexec',
      '--gpu',
      '--path',
      `/?backend=${backend}`,
      './scripts/live-check.probe.ts',
      ...process.argv.slice(2),
    ],
    { stdio: ['inherit', 'pipe', 'pipe'] },
  );
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data: Buffer) => {
      const chunk = data.toString();
      output += chunk;
      process.stdout.write(chunk);
    });
  const code = await new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (value) => resolve(value ?? 1));
  });
  // Vitexec exits 0 after a page error, so only the marker proves the probe finished; any console error or warning
  // from the page fails the run as well. On SwiftShader the GL driver also warns that the probe's own readback stalls.
  const noisy = /^\[(error|warning|assert|page error)\](?!.*GL Driver Message \(OpenGL, Performance,)/m.test(output);
  if (code !== 0 || noisy || !output.includes(`pixi3d-hello-world-live-ok ${backend}`)) process.exit(1);
}
