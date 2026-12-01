import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { FontFeature } from '@pmndrs/glyph';
import { validateFontArtifact } from '@pmndrs/glyph/bake';

import { ROWS } from '../examples/src/scenes/text-opentype-features/config';

/**
 * Every baked font the landing page, the docs and the examples ship is validated against the artifact schema of
 * the package they are built with. A font baked by an older package fails here, in `check`, and not as a blank
 * page with `GlyphFontError: baked font asset is invalid` in a reader's console. The fix is a rebake:
 * `hero:bake` for the landing page, `bake:chorus`, `bake:explainer-fonts`, or the section's `scripts/bake-<section>-fonts.mts`.
 *
 * A bake keeps only the common OpenType layout features unless `layoutFeatures` adds more, and text that enables a
 * feature its font's bake dropped throws `GlyphInputError`. The second suite holds every scene that sets `features`
 * to the font it draws with, so a rebake that forgets a feature fails here and not as a blank demo.
 */
const site = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHIPPED = [
  // The landing page is the hero app, built into the site; see `build:landing`.
  join(site, '../apps/hero/assets'),
  // The script faces the examples' shaping scene draws with; see examples/src/fonts.ts and `bake:chorus`.
  join(site, 'landing/assets'),
  join(site, 'docs/assets/fonts'),
  // The examples draw from the hello-world app's checked-in fonts; see examples/src/fonts.ts.
  join(site, '../apps/r3f-hello-world/assets'),
];

function fonts(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return fonts(path);
    return entry.name.endsWith('.font.glb') ? [path] : [];
  });
}

describe('shipped font artifacts', () => {
  const artifacts = SHIPPED.flatMap(fonts);

  it('finds fonts in every directory that ships them', () => {
    expect(SHIPPED.map((directory) => fonts(directory).length > 0)).toEqual(SHIPPED.map(() => true));
  });

  it.each(artifacts.map((path) => [relative(site, path), path] as const))(
    '%s is valid for the current package',
    async (_name, path) => {
      const artifact = await validateFontArtifact(new Uint8Array(await readFile(path)));
      expect(artifact).toBeDefined();
    },
  );
});

/** The source tags a bake dropped, as the artifact records them (`PMNDRS_font.layoutFeatures.dropped`). */
async function droppedFeatures(path: string): Promise<ReadonlySet<string>> {
  const { document } = await validateFontArtifact(new Uint8Array(await readFile(path)));
  const extensions = document.extensions as
    | { readonly PMNDRS_font?: { readonly layoutFeatures?: { readonly dropped: readonly string[] } } }
    | undefined;
  return new Set(extensions?.PMNDRS_font?.layoutFeatures?.dropped ?? []);
}

/**
 * Every scene that sets `features`, the font it draws them with, and the features it enables. A scene added with
 * `features` and not listed here fails the scan below.
 */
const FEATURE_SCENES = [
  {
    scene: 'examples/src/scenes/text-opentype-features',
    font: join(site, 'docs/assets/fonts/styling/source-serif-features.font.glb'),
    features: ROWS.flatMap((row): readonly FontFeature[] => [...row.off, ...row.on]),
  },
] as const;

/** A `features` property in a style object: `{ features: … }`, `, features: …` or the shorthand `, features }`. */
const FEATURES_PROPERTY = /[{,]\s*features\s*[:,}]/;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('layout features the demos enable', () => {
  it('lists every scene that sets features', () => {
    const listed = FEATURE_SCENES.map(({ scene }) => join(site, scene));
    const unlisted = ['examples/src', 'landing/src', '../apps/hero/src', 'docs/components']
      .flatMap((directory) => sources(join(site, directory)))
      .filter((path) => !listed.some((scene) => path.startsWith(`${scene}/`)))
      .filter((path) =>
        readFileSync(path, 'utf8')
          .split('\n')
          .some((line) => FEATURES_PROPERTY.test(line)),
      )
      .map((path) => relative(site, path));
    expect(unlisted).toEqual([]);
  });

  it.each(FEATURE_SCENES.map((entry) => [entry.scene, entry] as const))(
    '%s enables only features its font was baked with',
    async (_scene, { font, features }) => {
      const dropped = await droppedFeatures(font);
      // The package's rule: a feature turned off (`value: 0`) never throws; any other value of a dropped tag does.
      const refused = features.filter((feature) => feature.value !== 0 && dropped.has(feature.tag));
      expect(refused.map((feature) => feature.tag)).toEqual([]);
    },
  );
});
