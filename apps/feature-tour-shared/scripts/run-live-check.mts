// The process side of every tour's live check: build the app, then run its probe in headless Chromium once per
// page. A tour's `scripts/live-check.mts` carries the workflow metadata and calls this from its package root.
import { execFileSync, spawn } from 'node:child_process';

export interface LiveCheckRun {
  /** The page the probe is injected into, for example `/?backend=webgl`. */
  readonly path: string;
  /** What the probe prints as its last statement. Vitexec exits 0 after a page error, so only this proves success. */
  readonly marker: string;
}

/** Builds the package in the working directory and runs `./scripts/live-check.probe.ts` for each run, in order. */
export async function runLiveCheck(runs: readonly LiveCheckRun[]): Promise<void> {
  execFileSync('pnpm', ['build'], { stdio: 'inherit' });
  for (const run of runs) {
    const child = spawn(
      'pnpm',
      ['exec', 'vitexec', '--gpu', '--path', run.path, './scripts/live-check.probe.ts', ...process.argv.slice(2)],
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
    if (code !== 0 || output.includes('[error]') || !output.includes(run.marker)) process.exit(1);
  }
}
