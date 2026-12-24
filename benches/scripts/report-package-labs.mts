/**
 * Joins the shard reports of one Package performance run. Reads the planned shards from `$SHARDS`, the limit from
 * `$WARN_SLOWER_PERCENT` and each shard's files from `<directory>/<shard>/`; writes `<report>` and the job summary.
 */
import { appendFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { renderShardReports } from './support/labs-summary.mts';

const [directory, report] = process.argv.slice(2);
if (directory === undefined || report === undefined) throw new Error('Pass <directory> <report>');
const shards = JSON.parse(process.env.SHARDS ?? '') as { name: string; files: string }[];
const limit = process.env.WARN_SLOWER_PERCENT;
const { markdown, commands, exitCode } = await renderShardReports({
  shards,
  directory: resolve(directory),
  ...(limit === undefined || limit === '' ? {} : { warnSlowerPercent: Number(limit) }),
});
process.stdout.write(commands);
await writeFile(resolve(report), markdown);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
process.exitCode = exitCode;
