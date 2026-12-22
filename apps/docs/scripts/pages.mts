import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// node scripts/pages.mts <commit>   Writes down which longer pages there are to read on in, with their titles and
// sections, as they stand at a commit that is on GitHub. The site links to them there and copies none of their text.
const DOCS = 'site/docs/';
const git = (...words: string[]): string => execFileSync('git', words, { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

const slug = (title: string): string =>
  title
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replaceAll(/\s/gu, '-');

function pageOf(source: string): { title: string; about: string; sections: string[] } {
  const said = (name: string): string =>
    (new RegExp(`^${name}: *(.*)$`, 'mu').exec(source)?.[1] ?? '').replaceAll(/^['"]|['"]$/gu, '');
  const heads = source.replaceAll(/^```[\s\S]*?^```/gmu, '').matchAll(/^##+ (.+)$/gmu);
  return {
    title: said('title'),
    about: said('description'),
    sections: [...heads].map(([, one]) => slug(one!)),
  };
}

const [, , at] = process.argv;
if (at === undefined) throw new Error('Name a commit.');
const commit = git('rev-parse', at);
const pages = git('ls-tree', '-r', '--name-only', '--full-tree', commit)
  .split('\n')
  .filter((path) => path.startsWith(DOCS) && path.endsWith('.mdx'))
  .map((path) => [path.slice(DOCS.length, -4), pageOf(git('show', `${commit}:${path}`))]);
const out = fileURLToPath(new URL('../knowledge/pages.json', import.meta.url));
writeFileSync(out, `${JSON.stringify({ commit, pages: Object.fromEntries(pages) }, undefined, 2)}\n`);
console.log(`${pages.length} pages at ${commit}`);
