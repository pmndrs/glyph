import { Text as ThreeText } from '@pmndrs/glyph/three';
import { type RootState, useFrame, useThree } from '@react-three/fiber/webgpu';
import { useWorld } from 'koota/react';
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import { type Object3D, type RenderPipeline, WebGPUBackend, type WebGPURenderer } from 'three/webgpu';
import { paced } from '../quality/utils';

type Phase = 'preparing' | 'compiling' | 'settling' | 'ready' | 'failed';
const checks = new Map<string, () => boolean>();
const listeners = new Set<() => void>();
let phase: Phase = 'preparing';
let pipeline: RenderPipeline | null = null;
let failure = '';

/** Animation starts only after retained geometry, every draw variant, and GPU uploads are ready. */
export function useHeroReady(): boolean {
  return usePreparationStatus().phase === 'ready';
}

function publish(next: Phase): void {
  phase = next;
  document.documentElement.dataset.heroState = next;

  // Once the live page has been seen, the still has done its work: a canvas rebuilt for another tier prepares
  // behind plain black, as the loop's cut is, and not behind a picture of the spread.
  if (next === 'ready') document.documentElement.dataset.heroLive = 'true';

  // User Timing marks, so a check can split the preparation into its phases.
  performance.mark(`hero-${next}`);

  for (const listener of listeners) listener();
}

/** Registers a component's concrete preparation condition, including work completed after text commits. */
export function usePreparation(name: string, check: () => boolean): void {
  const read = useEffectEvent(check);

  useEffect(() => {
    checks.set(name, () => read());

    return () => {
      checks.delete(name);
    };
  }, [name]);
}

/** Tests the mounted text producers, including texts hidden until a later beat. */
export function textPrepared(root: Object3D | null): boolean {
  if (root === null) return false;

  let count = 0;
  let prepared = true;

  root.traverse((object) => {
    if (object instanceof ThreeText && !(object.parent instanceof ThreeText)) {
      count++;
      if (object.commitState().status !== 'committed') prepared = false;
    }
  });

  return count > 0 && prepared;
}

async function uploadsComplete(renderer: WebGPURenderer): Promise<void> {
  if (renderer.backend instanceof WebGPUBackend) {
    // Three 0.185.1 owns this initialized device. @types/three 0.185.4 omits WebGPUBackend.device.
    const backend = renderer.backend as WebGPUBackend & {
      device: { queue: { onSubmittedWorkDone(): Promise<void> } };
    };
    await backend.device.queue.onSubmittedWorkDone();
  }
}

/** Hands the render job the post pipeline the frame is drawn through, and disposes it when it is replaced. */
export function usePostPipeline(next: RenderPipeline): void {
  useEffect(() => {
    pipeline = next;

    return () => {
      if (pipeline === next) pipeline = null;

      next.dispose();
    };
  }, [next]);
}

/** Draw the frame through the post pipeline once there is one. */
function renderFrame({ renderer, scene, camera }: RootState): void {
  if (pipeline === null) renderer.render(scene, camera);
  else pipeline.render();
}

/** Owns the render job so warm-up uses the same targets, transmission, and post passes as playback. */
export function PrepareHero() {
  const required = ['page', 'headline', 'outline'];

  const state = useThree();
  const world = useWorld();
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    publish('preparing');

    return () => {
      alive.current = false;
    };
  }, []);

  useFrame(
    () => {
      if (phase === 'compiling' || phase === 'failed') return;

      if (phase === 'ready') {
        renderFrame(state);

        return;
      }

      const { renderer, scene, camera } = state;

      const fail = (error: unknown) => {
        if (!alive.current) return;

        failure = error instanceof Error ? error.message : String(error);
        publish('failed');
        console.error(error);
      };

      if (phase === 'settling') {
        // Compile/upload the normal visibility set too, before revealing the canvas or starting any clock.
        publish('compiling');

        try {
          renderFrame(state);

          void uploadsComplete(renderer).then(() => {
            if (alive.current) publish('ready');
          }, fail);
        } catch (error) {
          fail(error);
        }

        return;
      }

      const visibility: [Object3D, boolean, boolean][] = [];

      scene.traverse((object) => {
        visibility.push([object, object.visible, object.frustumCulled]);
        object.visible = true;
        object.frustumCulled = false;
      });

      try {
        renderFrame(state);

        if (
          scene.environment !== null &&
          pipeline !== null &&
          required.every((name) => checks.get(name)?.() === true)
        ) {
          publish('compiling');

          void renderer
            .compileAsync(scene, camera)
            .then(() => uploadsComplete(renderer))
            .then(() => {
              if (alive.current) publish('settling');
            }, fail);
        }
      } catch (error) {
        fail(error);
      } finally {
        for (const [object, visible, culled] of visibility) {
          object.visible = visible;
          object.frustumCulled = culled;
        }
      }
    },
    paced(world, { id: 'hero-render', phase: 'render' }),
  );

  return null;
}

/** Subscribe to preparation progress and its failure message. */
export function usePreparationStatus() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    () => phase,
  );

  return { phase: current, failure };
}
