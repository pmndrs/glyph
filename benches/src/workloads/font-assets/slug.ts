import { slug as slugFormat } from '@pmndrs/glyph';
import amiriFontUrl from '../../../fixtures/rendering/amiri-slug.font.glb?url';
import dancingScriptFontUrl from '../../../fixtures/rendering/dancing-script-slug.font.glb?url';
import dotGothicFontUrl from '../../../fixtures/rendering/dot-gothic-16-slug.font.glb?url';
import fontAwesomeFontUrl from '../../../fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb?url';
import interFontUrl from '../../../fixtures/rendering/inter-slug.font.glb?url';
import devanagariFontUrl from '../../../fixtures/rendering/noto-sans-devanagari-slug.font.glb?url';
import notoCjkShowcaseFontUrl from '../../../fixtures/rendering/noto-sans-cjk-showcase-slug.font.glb?url';
import sourceSerifFontUrl from '../../../fixtures/rendering/source-serif-4-slug.font.glb?url';
import showcaseManifest from '../../../fixtures/rendering/showcase-slug-fixtures-v0.json' with { type: 'json' };
import type { BenchmarkFontFixture } from '../../benchmark/font-fixtures';
import type { BakedSlugArtifactSource, BenchmarkFontAsset, BenchmarkFontAssetRequest } from './contracts';
import { compiledSlugData } from './compiled-data';
import {
  createFontDeliveryMetrics,
  loadBakedFont,
  loadSourceFont,
  measuredRuntimeFontBake,
  preloadBakedFont,
  sourceUrlForFixture,
} from './runtime';

export type { BakedSlugArtifactSource, FontDeliveryMetrics } from './contracts';

export type SlugFontAsset = Extract<BenchmarkFontAsset, { readonly technique: 'slug' }>;

interface SlugFixtureManifest {
  readonly fontFixture: BenchmarkFontFixture;
  readonly bytes: number;
  readonly sha256: string;
}

const fontUrls: Readonly<Record<BenchmarkFontFixture, string>> = {
  inter: interFontUrl,
  amiri: amiriFontUrl,
  'noto-sans-devanagari': devanagariFontUrl,
  'noto-sans-cjk-showcase': notoCjkShowcaseFontUrl,
  'dot-gothic-16': dotGothicFontUrl,
  'font-awesome-free-6.7.2': fontAwesomeFontUrl,
  'source-serif-4': sourceSerifFontUrl,
  'dancing-script': dancingScriptFontUrl,
};

const fixtureManifests = new Map(
  (showcaseManifest as { readonly artifacts: readonly SlugFixtureManifest[] }).artifacts.map((artifact) => [
    artifact.fontFixture,
    artifact,
  ]),
) as ReadonlyMap<BenchmarkFontFixture, SlugFixtureManifest>;

export async function preloadSlugFontAssets(
  fixtures: readonly BenchmarkFontFixture[],
  signal?: AbortSignal,
): Promise<void> {
  await Promise.all(
    fixtures.map((fixture) =>
      preloadBakedFont({
        artifact: fontUrls[fixture],
        raster: slugFormat(),
        ...(signal === undefined ? {} : { signal }),
      }),
    ),
  );
}

export async function loadSlugFontAsset(
  request: Extract<BenchmarkFontAssetRequest, { readonly technique: 'slug' }>,
): Promise<SlugFontAsset> {
  const { delivery, fixture, onProgress, signal } = request;
  signal?.throwIfAborted();
  const metrics = createFontDeliveryMetrics(delivery);
  if (delivery === 'runtime') {
    const loaded = await loadSourceFont({
      source: sourceUrlForFixture(fixture),
      raster: slugFormat(),
      runtimeBake: measuredRuntimeFontBake(metrics, onProgress),
      ...(signal === undefined ? {} : { signal }),
    });
    return {
      technique: 'slug',
      artifactBytes: metrics.coreArtifactBytes,
      atlasGpuBytes: 0,
      compressedBytes: metrics.sourceFontBytes,
      loaded,
      data: compiledSlugData(loaded),
      metrics,
    };
  }
  const source = request.bakedArtifact ?? fixtureManifestSource(fixture);
  const loaded = await loadBakedFont({
    artifact: source.url,
    raster: slugFormat(),
    ...(signal === undefined ? {} : { signal }),
  });
  return {
    technique: 'slug',
    artifactBytes: source.bytes,
    atlasGpuBytes: 0,
    compressedBytes: source.bytes,
    loaded,
    data: compiledSlugData(loaded),
    metrics,
  };
}

function fixtureManifestSource(fixture: BenchmarkFontFixture): BakedSlugArtifactSource {
  const manifest = fixtureManifests.get(fixture);
  if (manifest === undefined) throw new RangeError(`Unknown Slug font fixture: ${fixture}`);
  return { url: fontUrls[fixture], bytes: manifest.bytes, sha256: manifest.sha256 };
}
