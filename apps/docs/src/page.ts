import { path } from '@pmndrs/glyph/shape';
import { ShapeGroup, type Shape } from '@pmndrs/glyph/three/shape';
import { DirectionalLight, Group, HemisphereLight, Object3D, PointLight, type Ray } from 'three/webgpu';

import { ease, handle, layer, shape, Word } from './lib.js';
import { card, printed } from './materials.js';
import { ACCENTS, STAGE_CHARCOAL, STAGE_WHITE } from './palette.js';
import { ISLANDS, STOPS } from './islands/index.js';
import { Place, PLAN, type Roots } from './place.js';
import { hint } from './router.js';
import { Sheet } from './sheet.js';
import { stats } from './stats.js';
import { focused, type Param } from './world.js';

const RING = Sheet.RING;
/** How near the point looked at a place has to be to be built, and how far before it is taken down. */
const NEAR = 165;
const FAR = 250;
/**
 * How long building may go on in one frame, in milliseconds. A step that takes longer is the frame's last, and what it
 * made has yet to be set and drawn: a frame may have eight in all, and drawing alone needs half of them.
 */
const SPARE = 1;
/** How far over the usual a frame may go before the next is left alone, and for how many frames at most. */
const OVER = 2;
const PATIENCE = 3;
/** How many places keep their demo and code ready, the one looked at among them. */
const KEPT = 6;

/** One endless sheet. Everything on it and standing off it is a Glyph shape or a Glyph text, built as it is reached. */
export class Page {
  readonly root = new Group();
  readonly sheet: Shape;
  readonly light = new DirectionalLight('#fff6ea', 4.2);
  readonly aim = new Object3D();
  /** Follows the pointer, so lit type shines as it is passed over. */
  readonly lamp = new PointLight('#fff4e0', 0, 0, 1.2);
  readonly built = new Map<string, Place>();
  readonly #roots: Roots;
  readonly #title: Word;
  readonly #circle: Shape;
  readonly #sheet: Sheet;
  #settled = false;
  /** Places with a demo and code, the one last wanted at the end. */
  readonly #kept: string[] = [];
  /** Seconds since the reader last set out for somewhere. */
  #rest = 0;
  #here: string | null = null;
  /** Frames let go by in a row since something was last made. */
  #passed = 0;

  constructor(readonly narrow: boolean) {
    this.root.rotation.x = -Math.PI / 2;
    const ink = new ShapeGroup();
    const texts = handle.createTextGroup({ renderOrder: 5, material: printed }) as unknown as Group;
    const code = handle.createTextGroup({ renderOrder: 6, material: printed }) as unknown as Group;
    const raised = handle.createTextGroup({ renderOrder: 7, material: printed }) as unknown as Group;
    this.#roots = { ink, texts, code, raised };
    this.root.add(ink, texts, code, raised);

    this.sheet = shape(layer(ink, -2), {
      path: path((pen) => pen.rect(-1600, -1600, 3200, 3200)),
      fill: STAGE_CHARCOAL,
      material: card,
    });
    this.sheet.receiveShadow = true;

    this.#title = new Word('GLYPH', {
      font: 'black',
      size: Sheet.SIZE,
      face: STAGE_WHITE,
      lift: 'turn',
      depth: 3.4,
      delay: 0.09,
    });
    this.#title.position.set(-this.#title.width / 2, 0, 0);
    layer(ink, 3).add(this.#title);
    this.#title.traverse((object) => void (object.renderOrder = 3));

    // The ring connects the cover to the existing plan around it.
    this.#circle = shape(layer(ink, 0), {
      path: path((pen) => pen.ellipse(0, 0, RING)),
      fill: null,
      stroke: ACCENTS.cyan,
      strokeWidth: 0.11,
      strokeOpacity: 0.38,
    });
    this.#sheet = new Sheet(ink, texts, PLAN, this.#title.position.x);

    this.light.castShadow = true;
    this.light.shadow.mapSize.set(2048, 2048);
    this.light.shadow.bias = -0.0004;
    this.light.shadow.radius = 2.5;
    this.light.target = this.aim;
    this.lamp.position.set(0, 0, 12);
    this.root.add(this.light, this.aim, new HemisphereLight('#ffffff', '#8a857d', 0.8), this.lamp);
  }

  /** Stands a place up complete, with what is around it, for a reader who arrives at its address. */
  arrive(id: string | null): void {
    this.#settled = true;
    const [x, y] = id === null ? [0, 0] : PLAN.get(id)!;
    for (const [other, at] of PLAN)
      if (other === id || !other.includes('/') || Math.hypot(at[0] - x, at[1] - y) < NEAR) this.#plan(other).settle();
    this.#title.settle();
    this.#draw(60);
  }

  #plan(id: string): Place {
    const made = new Place(id, this.#roots, this.narrow);
    this.built.set(id, made);
    return made;
  }

  /** Works through what is to be made or cleared for as long as a frame can spare, so nothing the reader does waits. */
  #tend(x: number, y: number, wide: boolean): void {
    for (const place of this.built.values()) if (place.busy) return;
    if (stats.last > stats.cpu + OVER && this.#passed < PATIENCE) {
      this.#passed += 1;
      return;
    }
    this.#passed = 0;
    const until = performance.now() + SPARE;
    while (this.#step(x, y, wide) && performance.now() < until);
  }

  /** One piece of work, the most wanted first. Says whether there was one. */
  #step(x: number, y: number, wide: boolean): boolean {
    const here = focused();
    if (here !== null && this.#furnish(here)) return true;
    for (const place of this.built.values()) if (place.build()) return true;
    let next: string | undefined;
    let nearest = wide ? 330 : NEAR;
    for (const [id, at] of PLAN) {
      // From high up only the landmarks can be made out.
      if (this.built.has(id) || (wide && id.includes('/'))) continue;
      // The landmarks are the skyline: they stand wherever the reader is.
      const away = id.includes('/') ? Math.hypot(at[0] + 22 - x, at[1] + 18 - y) : 0;
      if (away < nearest) [next, nearest] = [id, away];
    }
    if (next !== undefined) {
      this.#plan(next);
      return true;
    }
    for (const [id, place] of this.built) {
      const away = Math.hypot(place.at[0] + 22 - x, place.at[1] + 18 - y);
      if (id === here || id === hint.id || !id.includes('/') || away < FAR) continue;
      if (this.#kept.includes(id) && this.#kept.length <= KEPT) continue;
      this.#forget(id);
      this.built.delete(id);
      place.dispose();
      return true;
    }
    const old = this.#kept.length > KEPT ? this.#kept.find((id) => this.built.get(id)!.folded) : undefined;
    if (old !== undefined) {
      this.built.get(old)!.clear();
      this.#forget(old);
      return true;
    }
    // What a reader points at is made before they press; what they may want next, once they have come to rest.
    if (hint.id !== null && hint.id !== here && this.#furnish(hint.id)) return true;
    return this.#rest > 2.4 && this.#likely(here).some((id) => this.#furnish(id));
  }

  #furnish(id: string): boolean {
    const place = this.built.get(id) ?? this.#plan(id);
    if (STOPS.has(id) && this.#kept.at(-1) !== id && (id === focused() || !this.#kept.includes(id))) {
      this.#forget(id);
      this.#kept.push(id);
    }
    return place.furnish();
  }
  #forget(id: string): void {
    const at = this.#kept.indexOf(id);
    if (at >= 0) this.#kept.splice(at, 1);
  }

  /** Where a reader who is here tends to go next: on, back, or into the island they are looking at. */
  #likely(here: string | null): readonly string[] {
    if (here === null) return [];
    const ids = [...STOPS.keys()];
    if (!STOPS.has(here)) {
      const { slug, exhibits } = ISLANDS.find((one) => one.slug === here)!;
      return exhibits.slice(0, 3).map((one) => `${slug}/${one.slug}`);
    }
    const at = ids.indexOf(here);
    return [ids[(at + 1) % ids.length]!, ids.at(at - 1)!, ids[(at + 2) % ids.length]!];
  }

  #draw(time: number, x = 0, y = 0): void {
    this.#circle.set({
      strokeEnd: Math.max(ease((time - 0.4) * 0.3), 0.0001),
    });
    this.#sheet.update(time, x, y);
  }

  update(delta: number, time: number, x: number, y: number, wide: boolean): void {
    this.#rest = this.#here === focused() ? this.#rest + delta : 0;
    this.#here = focused();
    this.#tend(x, y, wide);
    this.#title.lifted = this.#settled || time > 0.7;
    this.#title.update(delta);
    this.#draw(this.#settled ? 60 + time : time, x, y);
    for (const place of this.built.values()) place.update(delta, time, x, y);
    stats.places = this.built.size;
  }

  showPairing(show: boolean): void {
    this.#sheet.showPairing(show);
  }

  pairingAt(at: { readonly x: number; readonly y: number } | undefined): boolean {
    return this.#sheet.pairingAt(at);
  }

  /** What a ray meets: the code of the place in view, else a place on the page. */
  hit(ray: Ray, at: { readonly x: number; readonly y: number } | undefined): Hit | undefined {
    const near = this.built.get(focused() ?? '');
    const code = near?.pick(ray);
    if (near !== undefined && code !== undefined) return { place: near, ...code };
    if (at === undefined) return undefined;
    for (const place of this.built.values()) {
      if (!place.ready) continue;
      const [x, y] = place.at;
      if (at.x > x - 8 && at.x < x + place.width && at.y > y - 16 && at.y < y + place.depth + 22) return { place };
    }
    return undefined;
  }
}
export interface Hit {
  readonly place: Place;
  readonly param?: Param;
  readonly offset?: number;
}
