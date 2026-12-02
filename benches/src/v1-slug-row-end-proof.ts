import { glyph, msdf, type FontFace, type slug } from '@pmndrs/glyph';
import * as THREE from 'three/webgpu';
import interMsdfFontUrl from '../fixtures/rendering/inter-mtsdf.font.glb.gz?url';
import msdfManifest from '../fixtures/rendering/showcase-mtsdf-fixtures-v0.json' with { type: 'json' };
import { oppositeCoverage, ROW_END_TEXTS } from './row-end-coverage';
import { createBenchmarkThreeRoot, disposeBenchmarkThreeRoot } from './three-root';
import { fetchAuthenticatedGzipAsset } from './workloads/font-assets/authenticated-gzip';

/**
 * Draws the first three row-end glyphs at 96 px through Slug and through MSDF and counts the pixels only one of them
 * lights. The target is the proof's 256 by 128 one, already bound.
 */
export async function proveSlugRowEnd(
  renderer: THREE.WebGPURenderer,
  target: THREE.RenderTarget,
  slugFont: FontFace<typeof slug>,
): Promise<number> {
  const manifest = msdfManifest.artifacts.find((artifact) => artifact.fontFixture === 'inter');
  if (manifest === undefined) throw new Error('MTSDF Inter fixture manifest is missing');
  const artifact = await fetchAuthenticatedGzipAsset(interMsdfFontUrl, manifest, 'MTSDF font fixture');
  const msdfFont = glyph.fontFace(new Blob([artifact], { type: 'model/gltf-binary' }), { format: msdf });
  await msdfFont.load();
  const root = createBenchmarkThreeRoot('v1-slug-row-end');
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-128, 128, 64, -64, 0.1, 10);
  camera.position.z = 1;
  const draw = async (font: FontFace<typeof slug> | FontFace<typeof msdf>) => {
    const text = root.createText({
      font,
      text: ROW_END_TEXTS[0].slice(0, 3),
      style: { fontSize: 96, color: '#ffffff' },
    });
    text.position.set(-120, 62, 0);
    scene.add(text);
    try {
      await renderer.renderAsync(scene, camera);
      return await renderer.readRenderTargetPixelsAsync(target, 0, 0, 256, 128);
    } finally {
      text.removeFromParent();
      text.dispose();
    }
  };
  try {
    return oppositeCoverage(await draw(slugFont), await draw(msdfFont));
  } finally {
    msdfFont.dispose();
    disposeBenchmarkThreeRoot(root);
  }
}
