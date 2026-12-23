/**
 * The application `benchmark:smoke` builds against the packed `@pmndrs/glyph` archive. It reaches Glyph only through
 * its public exports, so keep it free of workspace imports. The runner drives it through `window.smoke`.
 */
import type { bitmap, msdf, slug } from '@pmndrs/glyph';
import type { Font } from '@pmndrs/glyph';
import { Text, useBitmap, useMsdf, useSlug } from '@pmndrs/glyph/react';
import type { Text as ThreeText } from '@pmndrs/glyph/three';
import { Canvas, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NoToneMapping } from 'three/webgpu';

import type { SmokeRow, SmokeState, Step } from './contract.ts';

const WIDTH = 640;
const HEIGHT = 480;
const ROW_PITCH = 56;
const ROWS = ['bitmap', 'msdf', 'slug', 'runtime', 'runtime-slug', 'second-msdf', 'second-bitmap', 'arabic'] as const;

type RowId = (typeof ROWS)[number];
type Format = typeof bitmap | typeof msdf | typeof slug;

/** The first edit keeps the glyph count, which rewrites retained GPU storage; the second grows it. */
const LATIN = ['Glyph smoke 123', 'Glyph maker 456', 'Glyph smoke edited 4567'] as const;
const ARABIC = ['السلام عليكم', 'السلام عليكن', 'السلام عليكم ورحمة الله'] as const;

const texts = new Map<RowId, ThreeText<Format>>();
let renderer: any;
let setEdit: ((edit: Step) => void) | undefined;
let setMounted: ((mounted: boolean) => void) | undefined;
/** Fonts load and bake at their own speed; the runner's timeout bounds it, not a frame count. */
const loaded = Promise.withResolvers<void>();

function Row({ id, font, value, size }: { id: RowId; font: Font<Format>; value: string; size: number }) {
  const index = ROWS.indexOf(id);
  return (
    <Text
      font={font}
      position={[-WIDTH / 2 + 24, HEIGHT / 2 - 16 - index * ROW_PITCH, 0]}
      ref={(text: ThreeText<Format> | null) => {
        if (text !== null) texts.set(id, text);
      }}
      style={{ color: '#ffffff', fontSize: size, lineHeight: 1 }}
    >
      {value}
    </Text>
  );
}

function Rows() {
  const [edit, updateEdit] = useState<Step>(0);
  const [mounted, updateMounted] = useState(true);
  const threeRenderer = useThree((state: any) => state.renderer ?? state.gl);

  const baked = {
    bitmap: useBitmap('/fonts/inter-bitmap.font.glb', { strikes: [16, 32] }),
    msdf: useMsdf('/fonts/inter-msdf.font.glb'),
    slug: useSlug('/fonts/inter-slug.font.glb'),
  };
  // No baked artifact: these bake in Workers from the font source. The first format asked of a source bakes in the
  // font Worker and each later one in that format's own Worker, so these cover all four. MSDF generation is by far
  // the slowest, so only the smallest face asks for it.
  const runtime = useBitmap('/fonts/Inter-Regular.ttf', { strikes: [32] });
  const runtimeSlug = useSlug('/fonts/Inter-Regular.ttf');
  useSlug('/fonts/Fredoka-Regular.ttf');
  const secondMsdf = useMsdf('/fonts/Fredoka-Regular.ttf');
  const secondBitmap = useBitmap('/fonts/Fredoka-Regular.ttf', { strikes: [32] });
  const arabic = useBitmap('/fonts/Amiri-Regular.ttf', { strikes: [40] });

  // The effect runs once every font above has loaded: a suspended render has no effects.
  useEffect(() => {
    renderer = threeRenderer;
    setEdit = updateEdit;
    setMounted = updateMounted;
    loaded.resolve();
  }, [threeRenderer]);

  if (!mounted) return null;
  const latin = LATIN[edit];
  return (
    <>
      <Row font={baked.bitmap} id="bitmap" size={32} value={latin} />
      <Row font={baked.msdf} id="msdf" size={32} value={latin} />
      <Row font={baked.slug} id="slug" size={32} value={latin} />
      <Row font={runtime} id="runtime" size={32} value={latin} />
      <Row font={runtimeSlug} id="runtime-slug" size={32} value={latin} />
      <Row font={secondMsdf} id="second-msdf" size={32} value={latin} />
      <Row font={secondBitmap} id="second-bitmap" size={32} value={latin} />
      <Row font={arabic} id="arabic" size={40} value={ARABIC[edit]} />
    </>
  );
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Bounded by frames, not time: a setter that requests no frame never commits and fails here. */
async function until(what: string, done: () => boolean): Promise<void> {
  for (let count = 0; count < 600; count += 1) {
    if (done()) return;
    await frame();
  }
  throw new Error(`${what} did not happen within 600 frames`);
}

function backend(): SmokeState['backend'] {
  if (renderer.backend.isWebGPUBackend === true) {
    const info = renderer.backend.device.adapterInfo;
    return { name: 'webgpu', adapter: `${info.vendor} ${info.architecture} ${info.device} ${info.description}`.trim() };
  }
  if (renderer.backend.isWebGLBackend !== true) throw new Error('the renderer has no known backend');
  const gl: WebGL2RenderingContext = renderer.backend.gl;
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    name: 'webgl2',
    adapter: String(gl.getParameter(extension === null ? gl.RENDERER : extension.UNMASKED_RENDERER_WEBGL)),
  };
}

window.smoke = {
  async state(expected) {
    const values = (id: RowId) => (id === 'arabic' ? ARABIC : LATIN)[expected];
    await loaded.promise;
    await until('every row committing its text', () =>
      ROWS.every((id) => {
        const text = texts.get(id);
        return text?.text === values(id) && text.commitState().status === 'committed';
      }),
    );
    // One frame for the draw that follows the commit, one for the compositor.
    await frame();
    await frame();
    return {
      backend: backend(),
      rows: ROWS.map((id): SmokeRow => {
        const text = texts.get(id)!;
        const box = text.boundingBox;
        const layout = text.glyphs();
        const clusters = [...layout.clusters];
        return {
          id,
          text: text.text,
          box: {
            x: WIDTH / 2 + text.position.x + box.min.x,
            y: HEIGHT / 2 - (text.position.y + box.max.y),
            width: box.max.x - box.min.x,
            height: box.max.y - box.min.y,
          },
          width: text.measure().width,
          glyphIds: [...layout.glyphIds],
          clusters,
          firstX: layout.x[clusters.indexOf(Math.min(...clusters))]!,
          lastX: layout.x[clusters.indexOf(Math.max(...clusters))]!,
        };
      }),
    };
  },
  edit(step) {
    setEdit!(step);
  },
  async unmount() {
    const mounted = [...texts.values()];
    setMounted!(false);
    await until('every Text being disposed', () =>
      mounted.every((text) => {
        try {
          text.measure();
          return false;
        } catch {
          return true;
        }
      }),
    );
    await frame();
    await frame();
  },
  async ink(png, rects) {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    if (image.width !== WIDTH || image.height !== HEIGHT) {
      throw new Error(`screenshot is ${String(image.width)}x${String(image.height)}`);
    }
    const context = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, WIDTH, HEIGHT).data;
    const lit = (x: number, y: number) => pixels[(y * WIDTH + x) * 4]! > 64;

    // Antialiasing may touch the pixel past a fractional edge.
    const padded = rects.map((rect) => ({
      left: Math.floor(rect.x) - 1,
      top: Math.floor(rect.y) - 1,
      right: Math.ceil(rect.x + rect.width) + 1,
      bottom: Math.ceil(rect.y + rect.height) + 1,
    }));
    let outside = 0;
    for (let y = 0; y < HEIGHT; y += 1) {
      for (let x = 0; x < WIDTH; x += 1) {
        if (!lit(x, y)) continue;
        if (!padded.some((box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)) outside += 1;
      }
    }
    return {
      outside,
      rows: padded.map((box) => {
        const mask: number[] = [];
        let [left, top, right, bottom] = [box.right, box.bottom, box.left, box.top];
        for (let y = box.top; y < box.bottom; y += 1) {
          for (let x = box.left; x < box.right; x += 1) {
            if (!lit(x, y)) continue;
            mask.push((y - box.top) * 4096 + (x - box.left));
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x + 1);
            bottom = Math.max(bottom, y + 1);
          }
        }
        return {
          coverage: mask.length / ((box.right - box.left) * (box.bottom - box.top)),
          gaps: [left - box.left, top - box.top, box.right - right, box.bottom - bottom],
          mask,
        };
      }),
    };
  },
};

createRoot(document.querySelector('#root')!).render(
  <Canvas
    dpr={1}
    frameloop="demand"
    orthographic
    renderer={{
      antialias: false,
      forceWebGL: new URLSearchParams(location.search).get('backend') === 'webgl2',
      toneMapping: NoToneMapping,
    }}
  >
    <color args={['#000000']} attach="background" />
    <Suspense fallback={null}>
      <Rows />
    </Suspense>
  </Canvas>,
);
