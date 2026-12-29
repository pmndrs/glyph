// The R3F lifecycle lane of the frustum culling page: the same pixel oracle, with every scene change made by React
// through `@pmndrs/glyph/react` and every frame stepped through R3F's own scheduler and renderer.
import { type bitmap, type msdf, type slug } from '@pmndrs/glyph';
import { GlyphProvider, Text, TextGroup, type R3fTextProps } from '@pmndrs/glyph/react';
import type { ThreeRoot } from '@pmndrs/glyph/three';
import { createRoot, flushSync, type RootStore, unmountComponentAtNode } from '@react-three/fiber';
import { StrictMode, Suspense, useLayoutEffect, type ReactElement } from 'react';
import * as THREE from 'three/webgpu';

import type { R3fLifecycleReport } from './frustum-culling-contract';
import { CullingProof, HEIGHT, WIDTH, createRenderTarget } from './frustum-culling-frame';

type Faces = Readonly<{
  bitmap: R3fTextProps<typeof bitmap>['font'];
  msdf: R3fTextProps<typeof msdf>['font'];
  slug: R3fTextProps<typeof slug>['font'];
}>;

/** What the React tree shows: each piece's x offset (600 or more is off screen) and the edited label's text. */
interface SceneState {
  readonly groupA: number | null;
  readonly groupB: number;
  readonly standalone: number;
  readonly editedText: string;
}

const ON = 0;
const OFF = 600;

/**
 * Mounts Glyph text off screen through R3F, brings it into view, edits it off screen, re-enters, unmounts one
 * TextGroup while its siblings stay, then unmounts the canvas root (R3F disposes the renderer it created, and the
 * Glyph root must get back the frame request it had) and mounts the same Glyph root again on a fresh renderer. Every state renders with culling on and off through R3F's frame
 * loop and must match pixel for pixel.
 */
export async function r3fLifecycle(
  backend: 'webgpu' | 'webgl2',
  root: ThreeRoot,
  faces: Faces,
): Promise<R3fLifecycleReport> {
  const foundInvalidate = root.onInvalidate;
  let current = await mountCanvas(backend);
  try {
    const proof = current.proof;
    const render = (state: SceneState) => current.render(tree(root, faces, state));
    const state: SceneState = { groupA: OFF, groupB: OFF, standalone: OFF, editedText: 'Edit me' };
    await render(state);
    await proof.parity('r3f: mounted off screen', 'empty', true);
    await render({ ...state, groupA: ON, groupB: ON, standalone: ON });
    await proof.parity('r3f: brought into view');
    await render({ ...state, groupA: OFF, groupB: ON, standalone: ON });
    await proof.parity('r3f: group moved off screen');
    // Edited off screen, then placed left of the view where only the new, longer text reaches into it.
    const edited = `Edited off screen ${'wide '.repeat(12)}`;
    await render({ ...state, groupA: OFF, groupB: ON, standalone: ON, editedText: edited });
    await proof.parity('r3f: edited while off screen');
    await render({ ...state, groupA: -WIDTH * 2, groupB: ON, standalone: ON, editedText: edited });
    await proof.parity('r3f: edited text grows into view from the left', 'any');
    await render({ ...state, groupA: ON, groupB: ON, standalone: ON, editedText: edited });
    await proof.parity('r3f: edited group re-entered');
    const withGroup = await proof.frame(true);
    await render({ ...state, groupA: null, groupB: ON, standalone: ON, editedText: edited });
    await proof.parity('r3f: one TextGroup unmounted, siblings kept');
    const withoutGroup = await proof.frame(true);
    if (withoutGroup.calls >= withGroup.calls) {
      throw new Error(`r3f: unmounting a TextGroup kept its draws (${String(withoutGroup.calls)} calls)`);
    }

    const rendererDisposed = await current.unmount();
    if (!rendererDisposed) throw new Error('r3f: unmounting the canvas did not dispose the renderer R3F created');
    const rootReleased = root.onInvalidate === foundInvalidate;
    if (!rootReleased) throw new Error('r3f: the unmounted canvas left its frame request on the Glyph root');
    current = await mountCanvas(backend, proof);
    const remounted = current.proof;
    await current.render(tree(root, faces, { ...state, groupA: ON, groupB: ON, standalone: ON }));
    await remounted.parity('r3f: remounted on a fresh renderer');
    await current.render(tree(root, faces, { ...state, groupA: OFF, groupB: OFF, standalone: OFF }));
    await remounted.parity('r3f: fresh renderer, all off screen', 'empty', true);
    return { cases: remounted.cases, rendererDisposed, rootReleased, backend: current.backend };
  } finally {
    await current.unmount();
    current.proof.target.dispose();
    current.proof.dispose();
  }
}

interface MountedCanvas {
  readonly proof: CullingProof;
  readonly backend: 'webgpu' | 'webgl2';
  render(element: ReactElement): Promise<void>;
  /** Unmounts the root; resolves whether R3F disposed the renderer it created. */
  unmount(): Promise<boolean>;
}

/** A canvas root whose renderer R3F creates (and owns); `previous` hands the pixel oracle to the new renderer. */
async function mountCanvas(backend: 'webgpu' | 'webgl2', previous?: CullingProof): Promise<MountedCanvas> {
  const canvas = document.createElement('canvas');
  const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT / 2, -HEIGHT / 2, 0.1, 10);
  camera.position.z = 1;
  // R3F would otherwise refit a camera it was handed to the canvas size.
  (camera as THREE.OrthographicCamera & { manual?: boolean }).manual = true;
  const root = createRoot(canvas);
  await root.configure({
    camera,
    dpr: 1,
    frameloop: 'never',
    renderer: { antialias: false, forceWebGL: backend === 'webgl2' },
    size: { width: WIDTH, height: HEIGHT, top: 0, left: 0 },
  });
  let store: RootStore | undefined;
  const state = () => {
    if (store === undefined) throw new Error('r3f: the root has not rendered');
    return store.getState();
  };
  flushSync(() => {
    store = root.render(null);
  });
  const renderer = state().renderer as THREE.WebGPURenderer;
  renderer.setClearColor(0x000000, 1);
  const actual = renderer.backend instanceof THREE.WebGLBackend ? 'webgl2' : 'webgpu';
  if (actual !== backend) throw new Error(`r3f: asked for ${backend}, R3F created ${actual}`);
  let disposed = false;
  const dispose = renderer.dispose.bind(renderer);
  renderer.dispose = () => {
    disposed = true;
    return dispose();
  };
  const advance = () => state().advance(performance.now());
  const scene = state().scene;
  // Each lane step is one commit; the marker's layout effect is the causal signal that it happened.
  let committed: (() => void) | undefined;
  // Each oracle restores the frustum test it found, so the previous one is released before this one patches it.
  previous?.dispose();
  const proof = new CullingProof(renderer, scene, previous?.target ?? createRenderTarget(), camera, advance);
  if (previous !== undefined) proof.cases.push(...previous.cases);
  let unmounted: Promise<boolean> | undefined;
  return {
    proof,
    backend: actual,
    async render(element) {
      const commit = new Promise<void>((resolve) => {
        committed = resolve;
      });
      flushSync(() => root.render(<Committed onCommit={() => committed?.()}>{element}</Committed>));
      await commit;
      const error = state().error;
      if (error !== null && error !== undefined) throw error;
    },
    unmount() {
      unmounted ??= new Promise((resolve) => {
        flushSync(() => unmountComponentAtNode(canvas, () => resolve(disposed)));
      });
      return unmounted;
    },
  };
}

function Committed({ onCommit, children }: { onCommit: () => void; children: ReactElement }): ReactElement {
  return (
    <Suspense fallback={null}>
      {children}
      <CommitMarker onCommit={onCommit} />
    </Suspense>
  );
}

function CommitMarker({ onCommit }: { onCommit: () => void }): null {
  useLayoutEffect(() => onCommit());
  return null;
}

/** Two batched groups (one Bitmap + MSDF, one Slug), a standalone label, each placed by its state offset. */
function tree(root: ThreeRoot, faces: Faces, state: SceneState): ReactElement {
  return (
    <StrictMode>
      <GlyphProvider handle={root}>
        {state.groupA === null ? null : (
          <TextGroup batching="group" position={[state.groupA, 0, 0]}>
            <Text font={faces.bitmap} position={[-100, 34, 0]} style={{ color: '#ffffff', fontSize: 16 }}>
              Bitmap group A
            </Text>
            <Text font={faces.msdf} position={[-100, 0, 0]} style={{ color: '#ff8080', fontSize: 20 }}>
              {state.editedText}
            </Text>
          </TextGroup>
        )}
        <TextGroup batching="group" position={[state.groupB, 0, 0]}>
          <Text font={faces.slug} position={[-100, -34, 0]} style={{ color: '#80ff80', fontSize: 20 }}>
            Slug group B
          </Text>
        </TextGroup>
        <Text font={faces.bitmap} position={[state.standalone + 20, 52, 0]} style={{ color: '#ffd040', fontSize: 16 }}>
          Standalone
        </Text>
      </GlyphProvider>
    </StrictMode>
  );
}
