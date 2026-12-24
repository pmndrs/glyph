import { path, type ShapePath } from '@pmndrs/glyph/shape';
import { Shape } from '@pmndrs/glyph/three/shape';
import { Group, NoToneMapping, PerspectiveCamera, Scene, WebGPURenderer } from 'three/webgpu';

import { FRAME, GUIDES, WORDMARK } from './wordmark.js';

/**
 * The word on the page a phone opens from the QR code. The page arrives with it as a flat line drawing; this draws the
 * same lines in the same place, then the letters come up out of them, and a finger turns the drawing.
 */
const DEPTH = 30;
const [left, top, wide, tall] = FRAME;
const LINE = { fill: null, stroke: '#d5dadf', strokeUnits: 'pixel', strokeWidth: 1 } as const;
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Letter {
  readonly front: Group;
  readonly face: Shape;
  readonly sides: Group;
  up: number;
  speed: number;
}

/** The corners of an outline, where a drafter joins its front to its back. */
function corners(d: string): [number, number][] {
  const found: [number, number][] = [];
  for (const contour of d.split('Z')) {
    const steps = [...contour.matchAll(/([MLQ])([^MLQ]+)/gu)].map(([, kind, at]) => ({
      kind,
      at: at!.trim().split(/\s+/u).map(Number).slice(-2) as [number, number],
    }));
    steps.forEach(({ kind, at }, index) => {
      if (index > 0 && (kind === 'L' || steps[index + 1]?.kind === 'L')) found.push(at);
    });
  }
  return found;
}

async function draw(canvas: HTMLCanvasElement): Promise<void> {
  const renderer = new WebGPURenderer({ canvas, antialias: true, alpha: true });
  renderer.toneMapping = NoToneMapping;
  renderer.setClearColor(0x000000, 0);
  await renderer.init();
  const scene = new Scene();
  const camera = new PerspectiveCamera(24, wide / tall, 10, 2000);
  camera.position.z = tall / 2 / Math.tan((12 * Math.PI) / 180);
  const board = new Group();
  scene.add(board);
  const word = new Group();
  word.position.set(-left - wide / 2, top + tall / 2, 0);
  board.add(word);

  const put = (parent: Group, order: number, line: ShapePath, look: object): Shape => {
    const shape = new Shape({ ...LINE, ...look, path: line });
    shape.renderOrder = order;
    parent.add(shape);
    return shape;
  };
  put(
    word,
    0,
    path((pen) => {
      for (const y of GUIDES) pen.moveTo(left - wide, y).lineTo(left + 2 * wide, y);
    }),
    { strokeOpacity: 0.35 },
  );
  const letters = WORDMARK.map(({ x, d }, index): Letter => {
    const at = new Group();
    at.position.x = x;
    const [front, sides] = [new Group(), new Group()];
    word.add(at.add(front, sides));
    const outline = path(d);
    put(at, 1, outline, {});
    const levels = new Map<number, number[]>();
    for (const [cx, cy] of corners(d)) levels.set(cy, [...(levels.get(cy) ?? []), cx]);
    for (const [y, xs] of levels) {
      const level = new Group();
      level.position.y = -y;
      level.rotation.x = -Math.PI / 2;
      sides.add(level);
      put(
        level,
        2,
        path((pen) => xs.forEach((cx) => pen.moveTo(cx, 0).lineTo(cx, DEPTH))),
        {},
      );
    }
    return {
      front,
      face: put(front, 3 + index, outline, { fill: '#ffffff', stroke: '#ffffff' }),
      sides,
      up: 0,
      speed: 0,
    };
  });

  const turn = { x: 0, y: 0, toX: 0, toY: 0, held: false };
  const began = performance.now();
  let last = began;
  const frame = (now: number): void => {
    const { clientWidth: w, clientHeight: h } = canvas;
    const dpr = Math.min(devicePixelRatio, 3);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
    }
    const passed = (now - began) / 1000 - 0.35;
    let due = still ? 0 : Math.min((now - last) / 1000, 0.1);
    last = now;
    for (; due > 0; due -= 1 / 240)
      for (const [index, letter] of letters.entries()) {
        letter.speed += (((passed > index * 0.09 ? 1 : 0) - letter.up) * 90 - letter.speed * 11) / 240;
        letter.up += letter.speed / 240;
      }
    for (const letter of letters) {
      if (still) letter.up = 1;
      const up = Math.max(letter.up, 0.001);
      letter.front.position.z = up * DEPTH;
      letter.sides.scale.z = up;
      letter.face.set({ fillOpacity: Math.min(1, up * 1.4), strokeOpacity: Math.min(1, up) });
    }
    const pose = still ? 1 : Math.min(1, Math.max(0, passed / 1.4));
    const eased = pose * pose * (3 - 2 * pose);
    const sway = still ? 0 : Math.sin(passed * 0.5) * 0.09;
    const ease = still ? 1 : 0.12;
    turn.x += (turn.toX - turn.x) * ease;
    turn.y += (turn.toY - turn.y) * ease;
    if (!turn.held) {
      turn.toX *= 0.985;
      turn.toY *= 0.985;
    }
    board.rotation.set(eased * 0.36 + turn.x, eased * (-0.5 + sway) + turn.y, 0);
    renderer.render(scene, camera);
    if (still && !turn.held) renderer.setAnimationLoop(null);
  };

  canvas.addEventListener('pointerdown', (event) => {
    turn.held = true;
    canvas.setPointerCapture(event.pointerId);
    renderer.setAnimationLoop(frame);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!turn.held) return;
    turn.toY = Math.max(-0.7, Math.min(1.4, turn.toY + event.movementX * 0.006));
    turn.toX = Math.max(-0.8, Math.min(0.6, turn.toX + event.movementY * 0.006));
  });
  for (const over of ['pointerup', 'pointercancel']) canvas.addEventListener(over, () => (turn.held = false));

  frame(began);
  document.documentElement.setAttribute('data-drawn', '');
  renderer.setAnimationLoop(frame);
}

// The buttons work without this, so a phone that cannot draw keeps the still picture.
const canvas = document.querySelector<HTMLCanvasElement>('#word canvas');
if (canvas !== null) draw(canvas).catch((problem: unknown) => console.warn(problem));
