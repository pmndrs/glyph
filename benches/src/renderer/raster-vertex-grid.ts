import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

const SWEEP_STEPS = 256;
// Sixteen RGBA32F pixels fill WebGPU's 256-byte readback row exactly, so the readback carries no row padding.
const TARGET_PIXELS = 16;
const QUAD_PIXELS = 20;
const QUAD_ORIGIN = -2;

/**
 * Measures how far a rasterizer places a vertex from where the vertex shader put it, in pixels.
 *
 * A quad whose color is the distance in pixels from its lower-left corner is drawn at 256 offsets across one pixel.
 * Every fragment then reads its own centre minus the corner the rasterizer used, so its difference from the ideal is
 * that corner's placement error plus any interpolation error. Rasterizers keep vertices on a fixed sub-pixel grid
 * (Vulkan requires at least 4 bits, a sixteenth of a pixel); steps of 1/256 land on every tie of a grid up to 7 bits
 * and exactly on the points of an 8-bit one.
 */
export async function measureVertexPlacementError(renderer: THREE.WebGPURenderer): Promise<number> {
  const previousTarget = renderer.getRenderTarget();
  const target = new THREE.RenderTarget(TARGET_PIXELS, TARGET_PIXELS, {
    format: THREE.RGBAFormat,
    type: THREE.FloatType,
  });
  const geometry = new THREE.PlaneGeometry(QUAD_PIXELS, QUAD_PIXELS).translate(
    QUAD_ORIGIN + QUAD_PIXELS / 2,
    QUAD_ORIGIN + QUAD_PIXELS / 2,
    0,
  );
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, blending: THREE.NoBlending });
  try {
    target.texture.colorSpace = THREE.NoColorSpace;
    material.outputNode = TSL.vec4(TSL.varying(TSL.positionGeometry.xy.sub(QUAD_ORIGIN)), 0, 1);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(0, TARGET_PIXELS, TARGET_PIXELS, 0, 0.1, 10);
    camera.position.z = 1;
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    renderer.setRenderTarget(target);
    let error = 0;
    for (let step = 0; step < SWEEP_STEPS; step += 1) {
      const offset = step / SWEEP_STEPS;
      mesh.position.set(offset, offset, 0);
      await renderer.renderAsync(scene, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, TARGET_PIXELS, TARGET_PIXELS);
      for (let index = 0; index < pixels.length; index += 4) {
        for (const axis of [0, 1]) {
          // Pixel centres sit at half-integers and readback row order differs by backend, so only the fraction
          // of a pixel is compared: ideal distance from the corner is (integer + 0.5 - QUAD_ORIGIN - offset).
          const distance = pixels[index + axis]! + offset + QUAD_ORIGIN - 0.5;
          const deviation = Math.abs(distance - Math.round(distance));
          if (!Number.isFinite(deviation)) throw new Error('vertex placement probe read a non-finite distance');
          if (deviation > error) error = deviation;
        }
      }
    }
    return error;
  } finally {
    renderer.setRenderTarget(previousTarget);
    geometry.dispose();
    material.dispose();
    target.dispose();
  }
}
