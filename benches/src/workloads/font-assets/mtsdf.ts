import { msdf as mtsdfFormat } from '@pmndrs/glyph';
import { MSDF_EM_SIZE, MSDF_PIXEL_RANGE } from '@pmndrs/glyph/core';
import amiriFontUrl from '../../../fixtures/rendering/amiri-mtsdf.font.glb?url';
import dancingScriptFontUrl from '../../../fixtures/rendering/dancing-script-mtsdf.font.glb?url';
import dotGothicFontUrl from '../../../fixtures/rendering/dot-gothic-16-mtsdf.font.glb?url';
import fontAwesomeFontUrl from '../../../fixtures/rendering/font-awesome-free-6.7.2-mtsdf.font.glb?url';
import interFontUrl from '../../../fixtures/rendering/inter-mtsdf.font.glb?url';
import devanagariFontUrl from '../../../fixtures/rendering/noto-sans-devanagari-mtsdf.font.glb?url';
import notoCjkShowcaseFontUrl from '../../../fixtures/rendering/noto-sans-cjk-showcase-mtsdf.font.glb?url';
import sourceSerifFontUrl from '../../../fixtures/rendering/source-serif-4-mtsdf.font.glb?url';
import showcaseManifest from '../../../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import type { BenchmarkFontFixture } from '../../benchmark/font-fixtures';
import type { BenchmarkFontAsset, BenchmarkFontAssetRequest } from './contracts';
import { compiledMsdfData } from './compiled-data';
import {
  createFontDeliveryMetrics,
  loadBakedFont,
  loadSourceFont,
  measuredRuntimeFontBake,
  preloadBakedFont,
  sourceUrlForFixture,
} from './runtime';

export type { FontDeliveryMetrics } from './contracts';

export type MtsdfFontAsset = Extract<BenchmarkFontAsset, { readonly technique: 'mtsdf' }>;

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

const fixtureManifests = new Map(showcaseManifest.artifacts.map((artifact) => [artifact.fontFixture, artifact]));

export async function preloadMtsdfFontAssets(
  fixtures: readonly BenchmarkFontFixture[],
  signal?: AbortSignal,
): Promise<void> {
  await Promise.all(
    fixtures.map((fixture) =>
      preloadBakedFont({
        artifact: fontUrls[fixture],
        raster: mtsdfFormat(),
        ...(signal === undefined ? {} : { signal }),
      }),
    ),
  );
}

export async function loadMtsdfFontAsset(
  request: Extract<BenchmarkFontAssetRequest, { readonly technique: 'mtsdf' }>,
): Promise<MtsdfFontAsset> {
  const { delivery, fixture, onProgress, signal } = request;
  signal?.throwIfAborted();
  const metrics = createFontDeliveryMetrics(delivery);
  const manifest = fixtureManifests.get(fixture);
  if (manifest === undefined) throw new RangeError(`Unknown MTSDF font fixture: ${fixture}`);
  const configuration = { ...manifest.configuration, planeUnitsPerEm: manifest.configuration.emSize };
  if (delivery === 'runtime') {
    if (configuration.emSize !== MSDF_EM_SIZE || configuration.pixelRange !== MSDF_PIXEL_RANGE) {
      throw new TypeError('runtime MTSDF fixture configuration must match the default bake request');
    }
    const loaded = await loadSourceFont({
      source: sourceUrlForFixture(fixture),
      raster: mtsdfFormat(),
      runtimeBake: measuredRuntimeFontBake(metrics, onProgress),
      ...(signal === undefined ? {} : { signal }),
    });
    return {
      technique: 'mtsdf',
      artifactBytes: metrics.coreArtifactBytes,
      atlasGpuBytes: 0,
      compressedBytes: metrics.sourceFontBytes,
      loaded,
      data: compiledMsdfData(loaded, configuration),
      metrics,
    };
  }
  const loaded = await loadBakedFont({
    artifact: fontUrls[fixture],
    raster: mtsdfFormat(),
    ...(signal === undefined ? {} : { signal }),
  });
  return {
    technique: 'mtsdf',
    artifactBytes: manifest.bytes,
    atlasGpuBytes: manifest.raster.runtimeTextureArray.basePaddedGpuBytes,
    compressedBytes: manifest.bytes,
    loaded,
    data: compiledMsdfData(loaded, configuration),
    metrics,
  };
}
