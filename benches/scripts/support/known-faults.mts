import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { KNOWN_FAULTS, type KnownFault } from '../../src/bombadil/known-faults.ts';

/** The tests of faults that only the check against HarfBuzz avoids. */
const OTHERS: Readonly<Record<string, string>> = {
  'unsafe-line-end': 'unsafe-line-end',
  'fixed-space-break': 'fixed-space-break',
};

function testOf(name: string): string | undefined {
  const fault = name in KNOWN_FAULTS ? KNOWN_FAULTS[name as KnownFault] : undefined;
  if (fault === undefined) return OTHERS[name];
  return 'test' in fault ? fault.test : undefined;
}

/** What a reduced test says: that the fault is still there, or not, or nothing because it broke in another way. */
async function run(test: string): Promise<'fails' | 'passes' | 'broken'> {
  const file = fileURLToPath(new URL(`../../bombadil/faults/${test}.test.mjs`, import.meta.url));
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', file], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let output = '';
  child.stdout.on('data', (part: Buffer) => (output += part.toString()));
  const code = await new Promise<number | null>((done, failed) => {
    child.once('error', failed);
    child.once('close', done);
  });
  if (code === 0) return /^# pass [1-9]/mu.test(output) ? 'passes' : 'broken';
  return /code: 'ERR_ASSERTION'/u.test(output) ? 'fails' : 'broken';
}

/** Throws when an avoided fault no longer fails its reduced test, so that no avoidance outlives its fix. */
export async function requireKnownFaults(names: Iterable<string>): Promise<void> {
  for (const name of names) {
    const test = testOf(name);
    const result = test === undefined ? 'fails' : await run(test);
    if (result === 'passes')
      throw new Error(`${name} is fixed: its test ${test!} passes. Take it off the avoided faults.`);
    if (result === 'broken') throw new Error(`the test ${test!} of ${name} fails for another reason than the fault`);
  }
}
