import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// node scripts/relay.mts start|stop|status   Keeps the relay running on this machine after the shell that started it
// has gone. PORT (4871) is where the site's front server looks for it; SITES (JSON) takes the place of the table of sites in wrangler.jsonc.
const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env['PORT'] ?? 4871);
const home = join(root, '.relay', String(port));
const pidFile = join(home, 'pid');
const log = join(home, 'log');

const running = (): number | undefined => {
  try {
    const pid = Number(readFileSync(pidFile, 'utf8'));
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
};
const healthy = async (): Promise<boolean> => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/relay/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
};

const [, , verb = 'status'] = process.argv;
if (verb === 'start') {
  const already = running();
  if (already !== undefined) {
    console.log(`already running, process ${already}, on http://127.0.0.1:${port}`);
    process.exit(0);
  }
  mkdirSync(home, { recursive: true });
  const out = openSync(log, 'a');
  const child = spawn(
    join(root, 'node_modules/.bin/wrangler'),
    [
      'dev',
      '--port',
      String(port),
      '--ip',
      '127.0.0.1',
      '--inspector-port',
      String(port + 1000),
      '--persist-to',
      join(home, 'state'),
      ...(process.env['SITES'] === undefined ? [] : ['--var', `SITES:${process.env['SITES']}`]),
      '--show-interactive-dev-session=false',
      // The log of requests would hold sessions' names, which are keys.
      '--log-level',
      'warn',
    ],
    {
      cwd: root,
      detached: true,
      stdio: ['ignore', out, out],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' },
    },
  );
  child.unref();
  closeSync(out);
  writeFileSync(pidFile, String(child.pid));
  const began = Date.now();
  while (!(await healthy())) {
    if (running() === undefined || Date.now() - began > 60_000) {
      console.log(`did not start; see ${log}`);
      process.exit(1);
    }
    await new Promise((later) => setTimeout(later, 250));
  }
  console.log(`relay on http://127.0.0.1:${port}, process ${child.pid}, log ${log}`);
} else if (verb === 'stop') {
  const pid = running();
  if (pid === undefined) console.log('not running');
  else {
    // It was started as the head of its own group, so the runtime it started goes with it.
    process.kill(-pid, 'SIGTERM');
    console.log(`stopped process ${pid}`);
  }
  rmSync(pidFile, { force: true });
} else {
  const pid = running();
  console.log(
    pid === undefined
      ? 'not running'
      : `process ${pid} on http://127.0.0.1:${port}, ${(await healthy()) ? 'answering' : 'not answering'}`,
  );
}
