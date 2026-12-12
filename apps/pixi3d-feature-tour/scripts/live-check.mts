/* @workflow {
  "name": "pixi3d:tour:live-check",
  "summary": "Verify every feature-tour panel's layout facts and drawn pixels through PixiJS 3D on WebGPU and WebGL2.",
  "requirements": "Workspace dependencies, built Glyph, project Chromium with WebGPU and WebGL2.",
  "writes": "Vite cache and stdout"
} */
import { spawn, execFileSync } from 'node:child_process';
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
  if (code !== 0 || output.includes('[error]') || !output.includes(`pixi3d-feature-tour-live-ok ${backend}`)) {
    process.exit(1);
  }
}
