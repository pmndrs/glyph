import { spawnSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs the pinned `@pmndrs/docs` generator with three corrections applied to it.
 *
 * As published, 4.1.2 hands every page's compiled body to its client components (the navigation, the search and a
 * context), so each page's HTML and its prefetch payload contain every other page. At 96 pages that is 9 MB of HTML
 * per page. The components read titles, URLs and tables of contents only, so the layout is edited to keep the bodies
 * on the server. The edit is exact-match on the pinned version and fails loudly if the source no longer matches;
 * remove it when the generator stops serializing bodies.
 *
 * Next.js gives each static page 60 seconds to render, and fails the whole export after three tries. On a loaded
 * machine the MDX pages with many fences exceed that, so the config allows ten minutes; output is unchanged.
 *
 *   node scripts/docs-generator.mts build docs dist/docs --format website …
 */
const VERSION = '4.1.2';
const site = resolve(fileURLToPath(new URL('..', import.meta.url)));
const cache = join(site, '.npx-cache');
const env = { ...process.env, npm_config_cache: cache };

const ANCHOR = '  const { docs, doc } = await getData(...slug)\n';
const REPLACEMENT = `  const { docs: compiledDocs, doc: compiledDoc } = await getData(...slug)
  // glyph-site: client components are serialized with their props; keep compiled page bodies on the server.
  const docs = compiledDocs.map((entry) => ({ ...entry, content: null }))
  const doc = { ...compiledDoc, content: null }
`;

function npx(args: readonly string[]): number {
  return spawnSync('npx', ['-y', `@pmndrs/docs@${VERSION}`, ...args], { cwd: site, env, stdio: 'inherit' }).status ?? 1;
}

const CONFIG_ANCHOR = '  distDir,\n  output,\n';
const CONFIG_REPLACEMENT = `  distDir,
  output,
  // glyph-site: a page that renders slowly on a loaded machine is not a failed export.
  staticPageGenerationTimeout: 600,
`;

/**
 * A docs page links to every page in its sidebar, and Next prefetches each link it can see. With the search index in
 * the layout, one prefetch is 1.2 MB, so opening a page fetched some twenty megabytes it would mostly never use.
 * The links are told not to prefetch; a page is fetched when the reader asks for it.
 */
const NAV_LINK_ANCHOR = '    <Link\n      {...props}\n';
const NAV_LINK_REPLACEMENT = '    <Link\n      prefetch={false}\n      {...props}\n';
const PAGER_EDITS = ['previousPage', 'nextPage'].map((page): [string, string] => {
  const rel = page === 'previousPage' ? 'prev' : 'next';
  return [`<Link href={${page}.url} rel="${rel}">`, `<Link prefetch={false} href={${page}.url} rel="${rel}">`];
});

/** `[file, anchor, replacement]` for every edit, in each installed copy of the pinned version. */
async function installedEdits(): Promise<[string, string, string][]> {
  return (await installedLayouts()).flatMap((layout): [string, string, string][] => {
    const source = join(layout, '../../..');
    return [
      [layout, ANCHOR, REPLACEMENT],
      ...PAGER_EDITS.map(([anchor, replacement]): [string, string, string] => [layout, anchor, replacement]),
      [join(source, 'components/Nav/NavCategory.tsx'), NAV_LINK_ANCHOR, NAV_LINK_REPLACEMENT],
      [join(source, 'components/Nav/NavCategoryCollapsible.tsx'), NAV_LINK_ANCHOR, NAV_LINK_REPLACEMENT],
      [join(layout, '../../../../next.config.mjs'), CONFIG_ANCHOR, CONFIG_REPLACEMENT],
    ];
  });
}

async function installedLayouts(): Promise<string[]> {
  const roots = await readdir(join(cache, '_npx'), { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const root of roots) {
    if (!root.isDirectory()) continue;
    const layout = join(cache, '_npx', root.name, 'node_modules/@pmndrs/docs/src/app/[...slug]/layout.tsx');
    const manifest = join(cache, '_npx', root.name, 'node_modules/@pmndrs/docs/package.json');
    const version = await readFile(manifest, 'utf8').then(
      (text) => (JSON.parse(text) as { version: string }).version,
      () => undefined,
    );
    if (version === VERSION) found.push(layout);
  }
  return found;
}

// Installing is a side effect of running; `--version` installs without building anything.
if ((await installedLayouts()).length === 0 && npx(['--version']) !== 0) process.exit(1);
const edits = await installedEdits();
if (edits.length === 0) throw new Error(`@pmndrs/docs@${VERSION} was not installed under ${cache}`);
for (const [file, anchor, replacement] of edits) {
  const source = await readFile(file, 'utf8');
  if (source.includes(replacement)) continue;
  if (!source.includes(anchor)) {
    throw new Error(`${file} no longer matches @pmndrs/docs@${VERSION}; review scripts/docs-generator.mts`);
  }
  await writeFile(file, source.replaceAll(anchor, replacement));
}

process.exit(npx(process.argv.slice(2)));
