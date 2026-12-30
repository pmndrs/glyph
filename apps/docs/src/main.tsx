import { glyph } from '@pmndrs/glyph';
import { Klipp, KlippControls } from '@pmndrs/klipp/react';
import type { KlippControlsThree } from '@pmndrs/klipp/three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { pass } from 'three/tsl';
import {
  Group,
  NoToneMapping,
  PCFShadowMap,
  Plane,
  Raycaster,
  RenderPipeline,
  Vector2,
  Vector3,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import { useLocation } from 'wouter';

import { phoneLink, session } from './agent/session.js';
import { describe } from './describe.js';
import { Contents, Meter, Skip } from './hud.js';
import { ISLANDS, STOPS } from './islands/index.js';
import { clamp, fetchFonts, loadFonts, mix, RARE_FONTS } from './lib.js';
import { bakeGrain, centre, DARK, spread, strip, upright } from './materials.js';
import { motion } from './motion.js';
import { Page, type Hit } from './page.js';
import { EDGE, PLAN } from './place.js';
import './relay.js';
import { again, apply, go, hint, idOf, record } from './router.js';
import { OPEN, Spoken } from './spoken.js';
import { sun } from './stage.js';
import { stats } from './stats.js';
import { Copy, Switcher } from './switcher.js';
import { actions, Edited, focused, openCode, places, sourceOf, wholeOffset, writable, type Param } from './world.js';

const query = new URLSearchParams(location.search);
const PAN = { axes: { x: 'panX', y: 'panY' } } as const;
const FOV = 30;
/** Holds the code while it is being typed; the page draws it. */
const typing = document.querySelector<HTMLTextAreaElement>('#typing')!;

interface Shot {
  readonly at: readonly [number, number, number];
  readonly across: number;
  readonly pitch: number;
  readonly yaw: number;
}
/** What has to be in view at a place, and how much empty page to leave around it. */
function shotOf(id: string | null, narrow: boolean): Shot {
  if (id === null) return { at: narrow ? [0, -6, 6] : [8, -15, 5], across: narrow ? 96 : 147, pitch: 25, yaw: 27 };
  if (!STOPS.has(id)) return { at: narrow ? [24, 14, 9] : [30, 26, 10], across: narrow ? 62 : 118, pitch: 24, yaw: 22 };
  return narrow
    ? { at: [14.5, -10, 2], across: 34, pitch: 62, yaw: 0 }
    : { at: [21, 8, 2], across: 94, pitch: 58, yaw: 8 };
}

function cursorFor(hit: Hit | undefined, overPairing: boolean): string {
  if (overPairing) return 'pointer';
  if (hit?.param !== undefined) return hit.param.options === undefined ? 'ew-resize' : 'pointer';
  if (hit?.offset !== undefined && writable(hit.place.id)) return 'text';
  return hit !== undefined && hit.place.id !== focused() ? 'pointer' : 'grab';
}

function PageView({ onReady }: { onReady: () => void }) {
  const scene = useThree((state) => state.scene) as Scene;
  const camera = useThree((state) => state.camera);
  const advance = useThree((state) => state.advance);
  const renderer = useThree((state) => state.renderer) as unknown as WebGPURenderer;
  const canvas = renderer.domElement;
  const width = useThree((state) => state.size.width);
  const height = useThree((state) => state.size.height);
  const controls = useRef<KlippControlsThree>(null);
  const [narrow] = useState(() => innerWidth < innerHeight);
  const [coarse] = useState(() => matchMedia('(pointer: coarse)').matches);
  const desktop = width > 760 && (height > 520 || !coarse);
  const page = useRef<Page>(null);
  const settled = useRef(true);
  const pointer = useRef(new Vector2());
  const sway = useRef(new Vector2());
  const lampAt = useRef(new Vector3());
  const look = useRef(new Vector3());
  const [path] = useLocation();
  const here = idOf(path);

  const fly = useCallback(
    (asked = 0.5) => {
      const klipp = controls.current;
      if (klipp === null) return;
      const damping = motion.still ? 0 : asked;
      const id = focused();
      const [x, y] = id === null ? [0, 0] : PLAN.get(id)!;
      const shot = shotOf(id, narrow);
      const aspect = width / height;
      // At compact desktop widths, leave the floor QR enough pixels along its foreshortened side.
      const coverTilt =
        id === null && !narrow ? 10 * clamp((1150 - width) / 350, 0, 1) * clamp((1.85 - aspect) / 0.25, 0, 1) : 0;
      const pitch = ((shot.pitch + coverTilt) * Math.PI) / 180;
      const yaw = (shot.yaw * Math.PI) / 180;
      // Fit the stacked specimen and easel between the navigation and the controls on a short phone viewport.
      const availableHeight = Math.max(height - (width > height ? 90 : 132), height * 0.7);
      const across =
        narrow && id !== null && STOPS.has(id) ? Math.max(shot.across, (width * 46) / availableHeight) : shot.across;
      // Give the floor QR and its caption clearance in a shallow desktop window.
      const coverPadding = id === null && !narrow ? Math.max(1, Math.min(1.2, aspect / 1.8)) : 1;
      const distance = (across * coverPadding) / (Math.tan((FOV * Math.PI) / 360) * 2 * Math.min(aspect, 1.9));
      const target = new Vector3(x + shot.at[0], shot.at[2], -(y + shot.at[1]));
      const position = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
        .multiplyScalar(distance)
        .add(target);
      settled.current = damping === 0;
      klipp.setLookAt(position, target, { damping });
    },
    [height, narrow, width],
  );

  // The address says where to be. The first one is where the page opens, complete and at rest.
  useEffect(() => {
    bakeGrain(renderer);
    const built = new Page(narrow);
    page.current = built;
    scene.add(built.root);
    scene.background = DARK;
    if (focused() !== null) built.arrive(focused());
    return () => void scene.remove(built.root);
  }, [narrow, renderer, scene]);
  const first = useRef(true);
  useEffect(() => {
    apply(location.pathname, location.search, location.hash);
    typing.blur();
    fly(first.current ? 0 : 0.5);
    first.current = false;
  }, [fly, here]);
  useEffect(() => {
    const travel = (): void => fly(0.5);
    again.addEventListener('go', travel);
    return () => again.removeEventListener('go', travel);
  }, [fly]);
  useEffect(() => {
    const back = (): void => void apply(location.pathname, location.search, location.hash);
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);

  useEffect(() => {
    const ray = new Raycaster();
    const plane = new Plane();
    const point = new Vector3();
    const locate = (event: PointerEvent): Vector3 | undefined => {
      const root = page.current?.root;
      if (root === undefined) return undefined;
      const bounds = canvas.getBoundingClientRect();
      pointer.current.set(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        1 - ((event.clientY - bounds.top) / bounds.height) * 2,
      );
      ray.setFromCamera(pointer.current, camera);
      plane.setFromNormalAndCoplanarPoint(new Vector3(0, 0, 1).applyQuaternion(root.quaternion), root.position);
      if (ray.ray.intersectPlane(plane, point) === null) return undefined;
      const at = root.worldToLocal(point);
      lampAt.current.copy(at);
      return at;
    };
    let press: { x: number; y: number; moved: boolean } | undefined;
    let drag: { id: string; param: Param; x: number; from: number } | undefined;
    let editing: string | undefined;
    let scrolling: { place: NonNullable<ReturnType<Page['built']['get']>>; row: number } | undefined;
    const select = (): void => {
      if (editing === undefined || document.activeElement !== typing) return;
      page.current?.built.get(editing)?.select({ start: typing.selectionStart, end: typing.selectionEnd });
    };
    const edit = (id: string, offset: number): void => {
      if (!writable(id)) return;
      // A reader who means to change it is given all of it, with the caret still where they pressed.
      const at = wholeOffset(id, offset);
      if (editing !== id) typing.value = sourceOf(id);
      editing = id;
      openCode(id);
      typing.focus({ preventScroll: true });
      typing.setSelectionRange(at, at);
      requestAnimationFrame(() => requestAnimationFrame(select));
    };
    const opened = (): void => {
      const id = focused();
      if (id !== null) edit(id, 0);
    };
    const typed = (): void => {
      if (editing === undefined) return;
      actions.write(editing, typing.value);
      record(editing);
      // The board is set again on the next frame, and the caret goes where the code then is.
      requestAnimationFrame(() => requestAnimationFrame(select));
    };
    const left = (): void => {
      if (editing !== undefined) page.current?.built.get(editing)?.select(undefined);
      editing = undefined;
      openCode(undefined);
    };
    const down = (event: PointerEvent): void => {
      if (event.target !== canvas) return;
      const at = locate(event);
      const found = page.current?.hit(ray.ray, at);
      press = { x: event.clientX, y: event.clientY, moved: false };
      // A press on code that has more to show takes hold of it: dragging then moves the code, not the page.
      const held = page.current?.built.get(focused() ?? '');
      const row = found?.param === undefined ? held?.codeRow(ray.ray) : undefined;
      if (held !== undefined && row !== undefined) {
        scrolling = { place: held, row };
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (found?.param === undefined && found?.offset === undefined) return;
      // The code takes this press, so the page must not.
      event.preventDefault();
      if (found.param === undefined) return;
      event.stopImmediatePropagation();
      const value = places.get(found.place.id)!.get(Edited)!.values[found.param.name]!;
      drag = { id: found.place.id, param: found.param, x: event.clientX, from: typeof value === 'number' ? value : 0 };
    };
    const move = (event: PointerEvent): void => {
      if (press !== undefined && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) press.moved = true;
      if (scrolling !== undefined) {
        event.stopImmediatePropagation();
        locate(event);
        const now = scrolling.place.codeRow(ray.ray);
        if (press?.moved === true && now !== undefined) scrolling.place.scroll(scrolling.row - now, true);
        return;
      }
      if (drag !== undefined) {
        event.stopImmediatePropagation();
        const { param, id, from, x } = drag;
        if (typeof param.value !== 'number') return;
        actions.set(id, { [param.name]: from + ((event.clientX - x) / 320) * (param.max! - param.min!) });
        record(id);
        return;
      }
      const at = locate(event);
      const found = page.current?.hit(ray.ray, at);
      for (const place of page.current?.built.values() ?? []) place.hover = place === found?.place;
      if (found !== undefined && found.place.id !== focused()) hint.id = found.place.id;
      page.current?.built.get(focused() ?? '')?.point(ray.ray);
      canvas.style.cursor = cursorFor(found, page.current?.pairingAt(at) === true);
    };
    const up = (event: PointerEvent): void => {
      const was = press;
      press = undefined;
      scrolling = undefined;
      if (drag !== undefined) {
        const { param, id } = drag;
        drag = undefined;
        if (param.options !== undefined && was?.moved === false) {
          const now = String(places.get(id)!.get(Edited)!.values[param.name]);
          actions.set(id, { [param.name]: param.options[(param.options.indexOf(now) + 1) % param.options.length] });
          record(id);
        }
        return;
      }
      if (was === undefined || was.moved || event.target !== canvas) return;
      const at = locate(event);
      if (page.current?.pairingAt(at) === true) {
        window.open(phoneLink, '_blank', 'noopener');
        return;
      }
      const found = page.current?.hit(ray.ray, at);
      if (found?.offset !== undefined) return edit(found.place.id, found.offset);
      typing.blur();
      if (found === undefined || found.place.id !== focused()) go(found?.place.id ?? up1(focused()));
    };
    // The wheel over code that has more to show moves the code; anywhere else it is the page's.
    const wheel = (event: WheelEvent): void => {
      if (event.target !== canvas || event.ctrlKey) return;
      locate(event as unknown as PointerEvent);
      const place = page.current?.built.get(focused() ?? '');
      if (place?.codeRow(ray.ray) === undefined) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      place.scroll((event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY) / 34);
    };
    const key = (event: KeyboardEvent): void => {
      // A control keeps the keys it has a use for.
      const own = event.target instanceof Element && event.target.closest('main :is(input, select, pre)') !== null;
      if (own && event.key !== 'Escape') return;
      if (event.key === 'PageDown' || event.key === 'PageUp') {
        const place = page.current?.built.get(focused() ?? '');
        if (place === undefined) return;
        event.preventDefault();
        return place.scroll((event.key === 'PageDown' ? 1 : -1) * (place.rows - 2));
      }
      if (event.key === 'Escape') return document.activeElement === typing ? typing.blur() : go(up1(focused()));
      if (document.activeElement === typing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const ids = [...places.keys()].filter((id) => id.includes('/'));
      const index = ids.indexOf(focused() ?? '');
      go(event.key === 'ArrowRight' ? ids[(index + 1) % ids.length]! : ids.at(index <= 0 ? -1 : index - 1)!);
    };
    addEventListener('pointerdown', down, true);
    addEventListener('pointermove', move, true);
    addEventListener('pointerup', up, true);
    addEventListener('keydown', key);
    addEventListener('wheel', wheel, { capture: true, passive: false });
    typing.addEventListener('input', typed);
    typing.addEventListener('blur', left);
    typing.addEventListener(OPEN, opened);
    document.addEventListener('selectionchange', select);
    // The surface an agent drives through the relay.
    (window as unknown as { glyphSite: unknown }).glyphSite = {
      describe,
      focus: (id: string | null) => (id !== null && !places.has(id) ? actions.focus(id) : go(id)),
      set(id: string, values: Record<string, unknown>) {
        const problem = actions.set(id, values);
        record(focused());
        return problem;
      },
      /** Shows all code for another library: `three`, `react`, `vue`, `typegpu`, `pixi` or `pixi-react`. */
      use(framework: string) {
        const problem = actions.use(framework);
        record(focused());
        return problem;
      },
      write(id: string, code: string | undefined) {
        const problem = actions.write(id, code);
        record(focused());
        return problem;
      },
      error: () => page.current?.built.get(focused() ?? '')?.error,
      /** What is on the page now, taken right after a frame, when the canvas still has it. */
      still: () => new Promise<string>((give) => asked.push(give)),
      check: async () => (await import('./check.js')).check(),
      settled: () => settled.current,
      page: () => page.current,
      renderer,
      stats,
      // A page stepped by hand has no animation loop to tell Three that a new frame began.
      advance(time: number) {
        (renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
        advance(time);
      },
    };
    return () => {
      removeEventListener('pointerdown', down, true);
      removeEventListener('pointermove', move, true);
      removeEventListener('pointerup', up, true);
      removeEventListener('keydown', key);
      removeEventListener('wheel', wheel, true);
      typing.removeEventListener('input', typed);
      typing.removeEventListener('blur', left);
      typing.removeEventListener(OPEN, opened);
      document.removeEventListener('selectionchange', select);
    };
  }, [advance, camera, canvas, renderer]);

  const setDpr = useThree((state) => state.setDpr);
  const pace = useRef({ slow: 0, dpr: Math.min(devicePixelRatio, 2) });
  // A page that opens at rest is past its opening.
  const clock = useRef(motion.still ? 60 : 0);
  const reach = useRef(80);
  const heading = useRef(38);
  const began = useRef(0);
  const shadowed = useRef(false);
  useFrame((_, rawDelta) => {
    began.current = performance.now();
    renderer.info.reset();
    const built = page.current;
    if (built === null) return;
    const delta = Math.min(rawDelta, 0.1);
    if (rawDelta < 0.5) stats.frame = mix(stats.frame, rawDelta * 1000, 0.08);
    // A screen this machine cannot fill in time is drawn at fewer pixels, a step at a time.
    const { current: rate } = pace;
    if (clock.current > 2) rate.slow = Math.max(0, rate.slow + (rawDelta > 0.02 && rawDelta < 0.2 ? 1 : -0.5));
    if (rate.slow > 24 && rate.dpr > 1) {
      rate.slow = 0;
      rate.dpr = Math.max(1, rate.dpr * 0.8);
      setDpr(rate.dpr);
    }
    if (!motion.still) clock.current += delta;

    const { root, light, aim, lamp, sheet } = built;
    // Where the view meets the page. The sheet stays under it, so the page has no end.
    const along = camera.getWorldDirection(look.current);
    const down = Math.max(-along.y, 0.12);
    const distance = camera.position.y / down;
    look.current.multiplyScalar(distance).add(camera.position);
    look.current.y = 0;
    centre.value.copy(look.current);
    // At an exhibit the light closes in on it, and its neighbours wait in the half dark.
    const close = STOPS.has(focused() ?? '') ? 0.56 : 0.75;
    spread.value = mix(spread.value, clamp(distance * close, 40, 900), settled.current ? 1 : 1 - Math.exp(-delta * 3));
    // A mistake in one place must not stop the page: the frame loop ends for good at the first error it is handed.
    try {
      built.showPairing(desktop && focused() === null && !session.used);
      built.update(delta, clock.current, look.current.x, -look.current.z, distance > 190);
    } catch (problem) {
      console.error(problem);
    }

    // The page leans a little toward the pointer about that point, so what stands off it slides over what lies on it.
    if (!motion.still) sway.current.lerp(pointer.current, 1 - Math.exp(-delta * 4));
    root.rotation.set(-Math.PI / 2 - sway.current.y * 0.02, 0, sway.current.x * 0.035);
    root.position.set(0, 0, 0);
    root.updateMatrix();
    const held = look.current.clone().applyAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
    root.position.copy(look.current).sub(held.applyMatrix4(root.matrix));
    root.updateMatrixWorld();
    upright.value.copy(root.matrixWorld).invert().premultiply(flat.matrix);
    sheet.position.set(Math.round(look.current.x), Math.round(-look.current.z), 0);
    // The strip light swings slowly on its own and follows the pointer across.
    strip.value = Math.sin(clock.current * 0.23) * 0.5 + sway.current.x * 0.35;

    // One shadow map follows what is looked at, sharp for a place and wide for the title.
    const id = focused();
    const follow = shadowed.current ? 1 - Math.exp(-delta * 5) : 1;
    shadowed.current = true;
    const [x, y] = id === null ? [0, 10] : [PLAN.get(id)![0] + 22, PLAN.get(id)![1] + 20];
    reach.current = mix(reach.current, id === null ? 75 : STOPS.has(id) ? 48 : 62, follow);
    aim.position.x = mix(aim.position.x, x!, follow);
    aim.position.y = mix(aim.position.y, y!, follow);
    heading.current = mix(heading.current, sun.angle ?? 65, 1 - Math.exp(-delta * 10));
    const turn = (heading.current * Math.PI) / 180;
    const rise = (27 * Math.PI) / 180;
    light.position.set(
      aim.position.x - Math.cos(turn) * Math.cos(rise) * 160,
      aim.position.y - Math.sin(turn) * Math.cos(rise) * 160,
      Math.sin(rise) * 160,
    );
    const lens = light.shadow.camera;
    if (Math.abs(lens.right - reach.current) > 0.05) {
      lens.left = lens.bottom = -reach.current;
      lens.right = lens.top = reach.current;
      lens.near = 1;
      lens.far = 340;
      lens.updateProjectionMatrix();
    }
    lamp.position.x = mix(lamp.position.x, lampAt.current.x - 3, 1 - Math.exp(-delta * 6));
    lamp.position.y = mix(lamp.position.y, lampAt.current.y - 10, 1 - Math.exp(-delta * 6));
    lamp.intensity = mix(lamp.intensity, id === null ? 0 : 9, 1 - Math.exp(-delta * 3));
    glyph.shape();
  });

  const pipeline = useRef<RenderPipeline>(null);
  const frames = useRef(0);
  useEffect(() => {
    renderer.info.autoReset = false;
    const drawn = pass(scene, camera);
    const glow = bloom(drawn, 0.55, 0.6, 1);
    glow.setResolutionScale(0.25);
    pipeline.current = new RenderPipeline(renderer, drawn.add(glow));
    return () => {
      pipeline.current?.dispose();
      pipeline.current = null;
    };
  }, [camera, renderer, scene]);
  // A graphics device can be taken away: the machine slept, or another page used it up. Only a new page gets another.
  useEffect(() => {
    const { device } = renderer.backend as unknown as { device?: GPUDevice };
    void device?.lost.then(({ reason, message }) => {
      if (reason === 'destroyed') return;
      console.error(`The graphics device was lost: ${message}`);
      const last = Number(sessionStorage.getItem('lost') ?? 0);
      sessionStorage.setItem('lost', String(Date.now()));
      if (Date.now() - last > 20_000) location.reload();
    });
  }, [renderer]);
  // Shaders keep a time of their own, which has to stop with the rest.
  useEffect(() => {
    const { nodeFrame } = (renderer as unknown as { _nodes: { nodeFrame: { time: number; update(by: number): void } } })
      ._nodes;
    const update = nodeFrame.update.bind(nodeFrame);
    nodeFrame.update = (by) => {
      const { time } = nodeFrame;
      update(by);
      if (motion.still) nodeFrame.time = time;
    };
  }, [renderer]);
  const failed = useRef('');
  useFrame(
    () => {
      if (pipeline.current === null) return;
      // What a frame throws would end every frame after it.
      try {
        pipeline.current.render();
      } catch (problem) {
        if (failed.current !== String(problem)) console.error(problem);
        failed.current = String(problem);
      }
      asked.splice(0).forEach((give) => give(pictureOf(canvas)));
      // The copy button is the page's own, so a keyboard reaches it, but it stays at the corner of the code.
      const button = document.querySelector<HTMLElement>('#copy');
      if (button !== null) {
        const place = page.current?.built.get(focused() ?? '');
        const seen = place !== undefined && place.corner(look.current);
        button.style.visibility = seen ? 'visible' : 'hidden';
        if (seen) {
          look.current.project(camera);
          const x = clamp(((look.current.x + 1) / 2) * width, 24, width - 24);
          button.style.transform = `translate(${x}px, ${((1 - look.current.y) / 2) * height}px) translate(-50%, -50%)`;
        }
      }
      stats.draws = renderer.info.render.drawCalls;
      stats.last = performance.now() - began.current;
      stats.cpu = mix(stats.cpu, stats.last, 0.08);
      stats.width = canvas.width;
      stats.height = canvas.height;
      // Nothing is shown until a whole frame of the place asked for has been drawn.
      frames.current += 1;
      if (frames.current !== 3) return;
      compileAside(renderer);
      const { device } = renderer.backend as unknown as { device?: GPUDevice };
      void (device?.queue.onSubmittedWorkDone() ?? Promise.resolve()).then(() => {
        onReady();
        // Every font is sent for now, those of the island the reader is on before the rest.
        const [slug] = (focused() ?? '').split('/');
        const near = ISLANDS.find((one) => one.slug === slug)?.exhibits.map((one) =>
          sourceOf(`${slug}/${one.slug}`, 'demo'),
        );
        fetchFonts(RARE_FONTS.filter((name) => near?.some((demo) => new RegExp(`\\b${name}\\b`, 'u').test(demo))));
      });
    },
    { phase: 'render' },
  );

  return (
    <Klipp>
      <KlippControls
        ref={controls}
        name="page"
        distance={200}
        minDistance={20}
        maxDistance={EDGE * 1.4}
        panLock={{ y: true, frame: 'orbit' }}
        mouseButtons={{ left: PAN }}
        touches={{ one: PAN }}
      >
        <KlippControls.Events onRest={() => (settled.current = true)} />
      </KlippControls>
    </Klipp>
  );
}
/**
 * From here on a shader that is needed for the first time is compiled beside the frames, and what it draws appears once
 * it is ready. Three.js does this for `compileAsync` alone; in a frame it would hold the whole page until it is done.
 */
function compileAside(renderer: WebGPURenderer): void {
  type Pipelines = { updateForRender(one: unknown): void; getForRender(one: unknown, promises: unknown[]): unknown };
  type Counted = { usedTimes: number; vertexProgram?: Counted; fragmentProgram?: Counted };
  const pipelines = (renderer as unknown as { _pipelines?: Partial<Pipelines> })._pipelines;
  if (pipelines?.getForRender === undefined || pipelines.updateForRender === undefined) return;
  // Three frees a shader with its last user, and a place that folds up would have it compiled again on the way back.
  // Holding one more use of each keeps it; freed while it compiles, WebGL would also go on asking after it for ever.
  const kept = new Set<unknown>();
  pipelines.updateForRender = (one) => {
    const made = pipelines.getForRender!(one, []) as Counted | undefined;
    if (made === undefined || kept.size >= KEPT_SHADERS || kept.has(made)) return;
    kept.add(made);
    for (const held of [made, made.vertexProgram, made.fragmentProgram]) if (held !== undefined) held.usedTimes += 1;
  };
}
/** More than the exhibits use between them, and an end to what live editing of a material can add. */
const KEPT_SHADERS = 96;
const asked: ((picture: string) => void)[] = [];
function pictureOf(canvas: HTMLCanvasElement): string {
  const small = document.createElement('canvas');
  small.width = Math.min(canvas.width, 1600);
  small.height = Math.round((canvas.height * small.width) / canvas.width);
  small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height);
  return small.toDataURL('image/webp', 0.8);
}
/** One step out: from an exhibit to its island, from an island to the title. */
const up1 = (id: string | null): string | null => (id?.includes('/') === true ? id.split('/')[0]! : null);

const flat = new Group();
flat.rotation.x = -Math.PI / 2;
flat.updateMatrix();

/** Whether this browser has any way to draw the page. */
const drawable = (): boolean => 'gpu' in navigator || document.createElement('canvas').getContext('webgl2') !== null;

function App() {
  const [plain, setPlain] = useState(() => !drawable() || sessionStorage.getItem('plain') === 'true');
  useEffect(() => {
    document.documentElement.toggleAttribute('data-plain', plain);
    if (!plain) document.documentElement.removeAttribute('data-ready');
    if (drawable()) sessionStorage.setItem('plain', String(plain));
  }, [plain]);
  const ready = useCallback(() => void document.documentElement.setAttribute('data-ready', ''), []);
  return (
    <>
      <Skip plain={plain} onPlain={drawable() ? setPlain : undefined} />
      {!plain && (
        <Canvas
          aria-hidden="true"
          frameloop={query.has('pace') ? 'never' : 'always'}
          camera={{ fov: FOV, near: 4, far: 3200, position: [0, 100, 100] }}
          dpr={[1, 2]}
          renderer={{ antialias: true, toneMapping: NoToneMapping, shadows: { type: PCFShadowMap } } as never}
        >
          <PageView onReady={ready} />
        </Canvas>
      )}
      <Contents />
      <Spoken plain={plain} />
      <Switcher />
      <Copy />
      {!plain && <Meter />}
    </>
  );
}

apply(location.pathname, location.search, location.hash);
await loadFonts();
createRoot(document.querySelector('#root')!).render(<App />);
