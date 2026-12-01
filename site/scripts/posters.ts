import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Where the posters are. A root's `posters` attribute is a URL base; the still for a scene is
 * `<base><scene>.webp`, and it is a checked-in file in the directory that base is served from.
 */
export interface PosterSet {
  /** The URL base a root names, with its trailing slash. */
  readonly base: string;
  /** The checked-in directory served at that base, relative to the site. */
  readonly directory: string;
  /** The colour the set's scenes draw on: what a box shows until its still arrives, and beside a still narrower than it. */
  readonly ground: string;
}

export const POSTER_SETS: readonly PosterSet[] = [
  // The examples' ground; see `examples/src/theme.ts`.
  { base: '/examples/thumbnails/', directory: 'examples/public/thumbnails', ground: '#07080b' },
  // The introduction's scenes set no background and draw on the root's opaque clear.
  { base: '/docs/assets/posters/introduction/', directory: 'docs/assets/posters/introduction', ground: '#000' },
];

/** One `<glyph-proxy>` as a docs page declares it. */
export interface DeclaredProxy {
  readonly scene: string;
  readonly poster: string | undefined;
  readonly aspect: string | undefined;
  readonly height: string | undefined;
}

/** A docs page that has an explainer root: the sections and poster base it names, and its proxies in order. */
export interface DeclaredPage {
  /** The page's route under `/docs/`, for example `guides/text/rich-text`. */
  readonly route: string;
  readonly sections: readonly string[];
  readonly posters: string | undefined;
  readonly proxies: readonly DeclaredProxy[];
}

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Reads the root and the proxies out of one page's MDX source; `undefined` when the page has no root. */
export function declaredPage(route: string, source: string): DeclaredPage | undefined {
  const root = /<glyph-explainer-root\b[^>]*>/.exec(source)?.[0];
  if (root === undefined) return undefined;
  const proxies = [...source.matchAll(/<glyph-proxy\b[^>]*>/g)].map(([tag]) => ({
    scene: attribute(tag, 'data-scene') ?? 'default',
    poster: attribute(tag, 'poster'),
    aspect: attribute(tag, 'aspect'),
    height: attribute(tag, 'height'),
  }));
  return {
    route,
    sections: (attribute(root, 'data-explainer-page') ?? '').split(/\s+/).filter(Boolean),
    posters: attribute(root, 'posters'),
    proxies,
  };
}

/** Every docs page with an explainer root, in route order. */
export function declaredPages(docs: string): DeclaredPage[] {
  const pages: DeclaredPage[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'components' && entry.name !== 'assets') visit(path);
      } else if (entry.name.endsWith('.mdx')) {
        const page = declaredPage(relative(docs, path).replace(/\.mdx$/, ''), readFileSync(path, 'utf8'));
        if (page !== undefined) pages.push(page);
      }
    }
  };
  visit(docs);
  return pages.sort((a, b) => a.route.localeCompare(b.route));
}

/** The URL of the still a proxy shows: its own `poster`, or its root's base and its scene. */
export function posterUrl(page: DeclaredPage, proxy: DeclaredProxy): string | undefined {
  if (proxy.poster !== undefined) return proxy.poster;
  if (page.posters === undefined || page.posters === '') return undefined;
  return `${page.posters.endsWith('/') ? page.posters : `${page.posters}/`}${encodeURIComponent(proxy.scene)}.webp`;
}

/** The checked-in file behind a poster URL, relative to the site, or `undefined` when no set serves that URL. */
export function posterFile(url: string): string | undefined {
  const set = POSTER_SETS.find(({ base }) => url.startsWith(base));
  return set === undefined ? undefined : join(set.directory, decodeURIComponent(url.slice(set.base.length)));
}

/** The scenes a set has a still for. */
export function posterScenes(site: string, set: PosterSet): string[] {
  const directory = join(site, set.directory);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.webp'))
    .map((name) => name.slice(0, -'.webp'.length))
    .sort();
}

/**
 * The stylesheet that puts each scene's still behind its proxy. A proxy is an empty element until the explainer
 * script has loaded and upgraded it; with these rules it already shows its poster, from the first paint of the
 * server-rendered page or of a page the docs app navigated to, on the colour its scene draws on. A rule is scoped
 * to pages whose root names the set, because two sets may both have a scene called `techniques`.
 */
export function posterStyles(sets: readonly (PosterSet & { readonly scenes: readonly string[] })[]): string {
  return sets
    .flatMap(({ base, ground, scenes }) => {
      const page = `:root:has(glyph-explainer-root[posters='${base}'])`;
      return [
        `${page} glyph-proxy{background-color:${ground}}`,
        ...scenes.map(
          (scene) =>
            `${page} glyph-proxy[data-scene='${scene}']:not([poster])` +
            `{background-image:url('${base}${encodeURIComponent(scene)}.webp')}`,
        ),
      ];
    })
    .join('\n');
}
