import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { EXAMPLE_SLUGS } from '../examples/src/catalog';
import { declaredPage, declaredPages, POSTER_SETS, posterFile, posterScenes, posterStyles, posterUrl } from './posters';

/**
 * A proxy shows a still of its scene until the scene's first frame, and those stills are checked-in files. A scene
 * with no still is a dark box: for as long as the scene takes to load, and for good if it fails. These hold every
 * proxy the docs declare, and every example the gallery lists, to a file on disk. The fix is a capture:
 * `capture:thumbnails -- <scene>`.
 */
const site = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pages = declaredPages(join(site, 'docs'));
const styles = readFileSync(join(site, 'docs/components/explainer/styles.css'), 'utf8');

describe('scene posters', () => {
  it('reads a root and its proxies from a page', () => {
    const page = declaredPage(
      'a/b',
      `<glyph-explainer-root id="scenes" data-explainer-page="layout styling" posters="/examples/thumbnails/" />
       <glyph-proxy root="scenes" data-scene="justify" aspect="16 / 9" />
       <glyph-proxy
         root="scenes"
         height="18rem"
         data-scene="rich text"
       />`,
    );
    expect(page?.sections).toEqual(['layout', 'styling']);
    expect(page?.proxies.map(({ scene, aspect, height }) => [scene, aspect, height])).toEqual([
      ['justify', '16 / 9', undefined],
      ['rich text', undefined, '18rem'],
    ]);
    expect(posterUrl(page!, page!.proxies[1]!)).toBe('/examples/thumbnails/rich%20text.webp');
    expect(posterFile('/examples/thumbnails/rich%20text.webp')).toBe('examples/public/thumbnails/rich text.webp');
    expect(declaredPage('plain', '# No scenes here')).toBeUndefined();
  });

  it('finds the docs pages that declare scenes', () => {
    expect(pages.length).toBeGreaterThan(40);
    expect(pages.flatMap((page) => page.proxies).length).toBeGreaterThan(70);
  });

  it.each(pages.map((page) => [page.route, page] as const))('%s has a still for every proxy', (_route, page) => {
    const missing = page.proxies.flatMap((proxy) => {
      const url = posterUrl(page, proxy);
      if (url === undefined) return [`${proxy.scene}: the root names no posters base and the proxy no poster`];
      const file = posterFile(url);
      if (file === undefined) return [`${proxy.scene}: ${url} is not served from a checked-in poster set`];
      return existsSync(join(site, file)) ? [] : [`${proxy.scene}: ${file} does not exist`];
    });
    expect(missing).toEqual([]);
  });

  it('has a still for every example the gallery lists', () => {
    const gallery = POSTER_SETS[0]!;
    const captured = new Set(posterScenes(site, gallery));
    expect(EXAMPLE_SLUGS.filter((slug) => !captured.has(slug))).toEqual([]);
  });

  it('writes each set its ground and one scoped background rule per still', () => {
    expect(
      posterStyles([
        { base: '/a/', directory: 'a', ground: '#07080b', scenes: ['one', 'two words'] },
        { base: '/b/', directory: 'b', ground: '#000', scenes: ['one'] },
      ]),
    ).toBe(
      [
        `:root:has(glyph-explainer-root[posters='/a/']) glyph-proxy{background-color:#07080b}`,
        `:root:has(glyph-explainer-root[posters='/a/']) glyph-proxy[data-scene='one']:not([poster]){background-image:url('/a/one.webp')}`,
        `:root:has(glyph-explainer-root[posters='/a/']) glyph-proxy[data-scene='two words']:not([poster]){background-image:url('/a/two%20words.webp')}`,
        `:root:has(glyph-explainer-root[posters='/b/']) glyph-proxy{background-color:#000}`,
        `:root:has(glyph-explainer-root[posters='/b/']) glyph-proxy[data-scene='one']:not([poster]){background-image:url('/b/one.webp')}`,
      ].join('\n'),
    );
  });

  // The element sizes itself from these attributes once it is upgraded; the stylesheet has to give the same box
  // before that, or the page jumps when the script arrives.
  it('sizes every declared box in the stylesheet, before the element is upgraded', () => {
    const declared = pages.flatMap((page) => page.proxies);
    const aspects = [...new Set(declared.flatMap(({ aspect }) => (aspect === undefined ? [] : [aspect])))];
    const heights = [...new Set(declared.flatMap(({ height }) => (height === undefined ? [] : [height])))];
    expect(aspects.filter((aspect) => !styles.includes(`glyph-proxy[aspect='${aspect}']`))).toEqual([]);
    expect(heights.filter((height) => !styles.includes(`glyph-proxy[height='${height}']`))).toEqual([]);
    expect(declared.filter(({ aspect, height }) => aspect === undefined && height === undefined)).toEqual([]);
  });
});
