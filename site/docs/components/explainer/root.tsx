import { createRoot, useFrame } from '@react-three/fiber/webgpu';
import { createElement, Fragment, Suspense, type ReactNode } from 'react';
import { NoToneMapping, PerspectiveCamera, WebGPURenderer, type ToneMapping } from 'three/webgpu';

import {
  GlyphInputStream,
  GlyphOutboundDispatcher,
  isGlyphSceneInput,
  type GlyphChannelMessage,
  type GlyphChannelTarget,
  type GlyphOutboundMessage,
  type GlyphSceneInput,
} from './channel';
import { advancePooledRoots } from './frame-scheduler';
import { GlyphFrameGate, type GlyphFrameTicket } from './frame-ticket';
import { GlyphLeasePolicy, type GlyphActivation } from './lease-policy';
import { GlyphRenderPool, type GlyphPoolSlot } from './render-pool';
import { beginGlyphRender, completeGlyphRender } from './render-readiness';
import { renderGlyphPresentation, type GlyphPresentationState } from './render-presentation';
import { GlyphFrameSettings, type ExplainerPageDefinition, type GlyphSceneProps } from './page';
import { ExplainerPageRegistry, explainerPageNames, type ExplainerPageLoader } from './page-registry';
import {
  largestGlyphSurface,
  proxyPointToVirtualFrame,
  type GlyphPoint,
  type GlyphSurfaceSize,
} from './shared-surface';
import { rankViewportTargets } from './viewport-ranking';

const RESIZE_SETTLE_MS = 120;
const STATS_INTERVAL_MS = 250;
const DEFAULT_HOVER_DELAY_MS = 160;
const DEFAULT_MAX_DPR = 2;
/** How much nearer the viewport centre, as a share of its height, a proxy must be to take a lease from a holder. */
const LEASE_MARGIN = 0.2;
/** The camera every scene starts from; a pooled root is put back to it before it takes another scene. */
const POOLED_CAMERA = { fov: 35, far: 100, near: 0.01, position: [0, 0, 7] as [number, number, number] };

export type GlyphRenderStats = Readonly<{
  active: number;
  idle: number;
  poolSize: number;
  poolLimit: number;
  copyMs: number;
  drawCalls: number;
  frameMs: number;
  fps: number;
}>;

export type { GlyphSceneInput } from './channel';

type GlyphProxyHandle = HTMLElement & {
  bind(root: GlyphOffscreenRootElement): void;
  channelId: string;
  refreshPoster(): void;
  admit(scene: string): GlyphFrameTicket;
  copy(
    surface: OffscreenCanvas | HTMLCanvasElement,
    frame: GlyphSurfaceSize,
    opaque: boolean,
    ticket: GlyphFrameTicket,
  ): void;
  releaseFrame(): void;
  rootId: string | undefined;
  scene: string;
};

type GlyphR3fRoot = ReturnType<typeof createRoot>;
type GlyphR3fStore = ReturnType<GlyphR3fRoot['render']>;
type GlyphR3fCamera = ReturnType<GlyphR3fStore['getState']>['camera'];
type GlyphPresenter = CanvasRenderingContext2D | ImageBitmapRenderingContext;
type GlyphSlotPresentationState = GlyphPresentationState<
  Parameters<WebGPURenderer['render']>[0],
  Parameters<WebGPURenderer['render']>[1]
>;

type GlyphRenderSlot = {
  pool: GlyphPoolSlot<GlyphProxyHandle>;
  r3f: GlyphR3fRoot;
  store: GlyphR3fStore | undefined;
  /** The root's own camera, kept so a scene that installed another one cannot leave it behind. */
  camera: GlyphR3fCamera | undefined;
  proxy: GlyphProxyHandle | undefined;
  /** The proxy whose scene is still mounted here, paused, after its lease ended. */
  warm: GlyphProxyHandle | undefined;
  scene: string | undefined;
  inputs: GlyphInputStream;
  /** What the mounted scene asked of the renderer; applied when this slot renders and at no other time. */
  frame: GlyphFrameSettings;
  ready: boolean;
  resizing: boolean;
  resizeToken: number;
  renderToken: number;
  /** What the proxy issued when this slot took its lease; every frame the slot renders is delivered under it. */
  ticket: GlyphFrameTicket | undefined;
  size: GlyphSurfaceSize;
};

const roots = new Map<string, GlyphOffscreenRootElement>();
let rootInstanceId = 0;
let proxyInstanceId = 0;

function GlyphSlotPresenter({ present }: { present: (state: GlyphSlotPresentationState) => void }) {
  useFrame((state) => present(state), { phase: 'render' });
  return null;
}

/**
 * Shared controller for a page's virtual explainer canvases.
 *
 * The custom element is the only DOM root. Internally it owns a bounded pool of logical R3F roots.
 * Every root shares one renderer, one offscreen surface, and therefore one
 * WebGPU device or WebGL context. A single page RAF advances all ready, visible roots; each root is
 * rendered and copied before the following root can overwrite the shared surface. Every logical
 * root uses one page-level virtual frame; each proxy is a centered HTML clipping window over it.
 *
 * A proxy that loses its lease keeps the last frame it was given, and its scene stays mounted and
 * paused in its slot until the slot is recycled for another proxy or retired after the idle TTL.
 */
export abstract class GlyphOffscreenRootElement extends HTMLElement {
  static observedAttributes = ['id', 'max-slots', 'idle-ttl', 'activation', 'max-dpr', 'posters'];

  #pool = new GlyphRenderPool<GlyphProxyHandle>(2);
  #slots = new Map<number, GlyphRenderSlot>();
  #proxies = new Set<GlyphProxyHandle>();
  #visible = new Map<GlyphProxyHandle, Readonly<{ distance: number; ratio: number }>>();
  #leases = new GlyphLeasePolicy<GlyphProxyHandle>();
  #sceneOverrides = new Map<GlyphProxyHandle, string>();
  #pendingInputs = new Map<GlyphProxyHandle, GlyphInputStream>();
  #priorityProxy: GlyphProxyHandle | undefined;
  #observer: IntersectionObserver | undefined;
  #intent: Readonly<{ proxy: GlyphProxyHandle; timer: ReturnType<typeof setTimeout> }> | undefined;
  #resizeObserver: ResizeObserver | undefined;
  #resizeTimer: ReturnType<typeof setTimeout> | undefined;
  #retireTimer: ReturnType<typeof setTimeout> | undefined;
  #statsPanel: HTMLDivElement | undefined;
  #statsEnabled = false;
  #lastStatsAt = -Infinity;
  #previousRenderedAt = -Infinity;
  #frameMs = 0;
  #copyMs = 0;
  #drawCalls = 0;
  #eventQueue: GlyphChannelMessage[] = [];
  #outbound = new GlyphOutboundDispatcher((messages) => this.#deliverOutbound(messages));
  #sequence = 0;
  #raf = 0;
  #visibilityRaf = 0;
  #started = false;
  #running = false;
  #registeredId: string | undefined;
  #instanceId = `glyph-root-${++rootInstanceId}`;
  #renderer: WebGPURenderer | undefined;
  /** The renderer's tone mapping as React Three Fiber configured it: what a scene that names none is drawn with. */
  #toneMapping: ToneMapping = NoToneMapping;
  #surface: OffscreenCanvas | HTMLCanvasElement | undefined;
  #frameSize: GlyphSurfaceSize = { dpr: 1, height: 1, width: 1 };
  #frameSizeDirty = true;
  #reconcilePending = false;
  #reconciling = false;
  #readyEventSent = false;
  #mounts = 0;

  protected abstract createScene(props: GlyphSceneProps): ReactNode;

  /**
   * Whether `createScene` can be called yet. A root whose scenes are still being fetched keeps every proxy on
   * its poster; the subclass calls `requestReconcile` when they arrive.
   */
  protected scenesReady(): boolean {
    return true;
  }

  protected requestReconcile(): void {
    this.#scheduleReconcile();
  }

  /**
   * The scenes this root was showing no longer belong to it (the page under it changed): end every lease and
   * make each slot take its next scene as new. A mounted scene stays in its slot until that replacement, because
   * scenes share fonts and an unmount would dispose one the incoming scene is about to retain.
   */
  protected invalidateScenes(): void {
    const now = performance.now();
    for (const slot of this.#slots.values()) {
      if (slot.proxy) this.#release(slot, now);
      if (slot.warm) this.#pool.forget(slot.warm);
      slot.warm = undefined;
      slot.scene = undefined;
      beginGlyphRender(slot);
    }
    this.#updateDebugAttributes();
    this.#updateLoop();
  }

  connectedCallback() {
    this.setAttribute('data-glyph-root', '');
    this.#pool = new GlyphRenderPool(this.#maxSlots());
    this.#observer = new IntersectionObserver(() => this.#queueVisibilitySync());
    this.#register();
    this.#statsEnabled =
      this.hasAttribute('stats') || new URLSearchParams(window.location.search).get('stats') === 'true';
    if (this.#statsEnabled) this.#mountStatsPanel();
    window.addEventListener('keydown', this.#toggleStats);

    this.#resizeObserver = new ResizeObserver(this.#onObservedResize);
    this.#resizeObserver.observe(this);
    window.addEventListener('resize', this.#onWindowResize);
    document.addEventListener('fullscreenchange', this.#onWindowResize);
    window.addEventListener('scroll', this.#onWindowScroll, { passive: true });
    this.#discover();
    this.#started = true;
    this.#syncVisibility();
    this.#scheduleReconcile();
  }

  disconnectedCallback() {
    this.#started = false;
    this.#running = false;
    cancelAnimationFrame(this.#raf);
    cancelAnimationFrame(this.#visibilityRaf);
    this.#visibilityRaf = 0;
    this.#observer?.disconnect();
    this.#resizeObserver?.disconnect();
    if (this.#resizeTimer !== undefined) clearTimeout(this.#resizeTimer);
    if (this.#retireTimer !== undefined) clearTimeout(this.#retireTimer);
    this.#resizeTimer = undefined;
    this.#retireTimer = undefined;
    this.removeAttribute('data-glyph-resizing');
    window.removeEventListener('resize', this.#onWindowResize);
    document.removeEventListener('fullscreenchange', this.#onWindowResize);
    window.removeEventListener('scroll', this.#onWindowScroll);
    this.#statsPanel?.remove();
    this.#statsPanel = undefined;
    window.removeEventListener('keydown', this.#toggleStats);
    this.#outbound.dispose();
    const slots = [...this.#slots.values()];
    for (const slot of slots) slot.r3f.unmount();
    // R3F unregisters scheduler jobs after its deferred unmount cleanup. All logical roots
    // share this renderer, so dispose it once after every scene has released its resources.
    const renderer = this.#renderer;
    window.setTimeout(() => {
      renderer?.dispose();
    }, 600);
    this.#slots.clear();
    this.#renderer = undefined;
    this.#surface = undefined;
    this.#frameSize = { dpr: 1, height: 1, width: 1 };
    this.#frameSizeDirty = true;
    for (const proxy of this.#proxies) proxy.releaseFrame();
    this.#proxies.clear();
    this.#visible.clear();
    this.#leases.clear();
    this.#cancelIntent();
    this.#sceneOverrides.clear();
    this.#pendingInputs.clear();
    this.#priorityProxy = undefined;
    this.#copyMs = 0;
    this.#readyEventSent = false;
    // A page that replaces one root with another of the same id connects the new one before this one leaves.
    if (this.#registeredId && roots.get(this.#registeredId) === this) roots.delete(this.#registeredId);
    this.#registeredId = undefined;
  }

  attributeChangedCallback(name: string) {
    if (!this.isConnected) return;
    if (name === 'id') this.#register();
    if (name === 'max-slots') this.#pool.setMax(this.#maxSlots());
    if (name === 'activation') {
      this.#leases.clear();
      this.#cancelIntent();
    }
    if (name === 'max-dpr') this.#frameSizeDirty = true;
    if (name === 'posters') for (const proxy of this.#proxies) proxy.refreshPoster();
    this.#scheduleReconcile();
  }

  /**
   * The poster a proxy shows when it names none itself: `<posters>/<scene>.webp`, when the root has a `posters`
   * base. One attribute on the root then gives every scene on the page its still.
   */
  posterFor(scene: string): string | undefined {
    const base = this.getAttribute('posters');
    if (base === null || base === '') return undefined;
    return `${base.endsWith('/') ? base : `${base}/`}${encodeURIComponent(scene)}.webp`;
  }

  /** Queue a scene change for a proxy, or the most visible proxy when no target is supplied. */
  setScene(scene: string, target: GlyphChannelTarget = 'root') {
    this.#outbound.publish({ type: 'scene', payload: { scene }, target });
  }

  /** Send input through the ordered page-local stream; adjacent pointer moves may be coalesced. */
  sendInput(input: GlyphSceneInput, target: GlyphChannelTarget = 'root') {
    this.#outbound.publish({ type: 'input', payload: input, target });
  }

  /** Map a proxy-local point into the centered page-level virtual frame. */
  mapProxyPoint(proxy: GlyphProxyHandle, point: GlyphPoint): GlyphPoint {
    const rect = proxy.getBoundingClientRect();
    return proxyPointToVirtualFrame(this.#frameSize, rect, point);
  }

  /** Publish a custom message to this root or one of its proxies on the same page. */
  postMessage<Payload>(type: string, payload: Payload, target: GlyphChannelTarget = 'all') {
    this.#outbound.publish({ type, payload, target });
  }

  register(proxy: GlyphProxyHandle) {
    if (!this.#proxies.has(proxy)) {
      this.#proxies.add(proxy);
      proxy.bind(this);
    }
    this.#observer?.observe(proxy);
    this.#resizeObserver?.observe(proxy);
    this.#frameSizeDirty = true;
    this.setAttribute('data-glyph-proxy-count', String(this.#proxies.size));
    this.#scheduleReconcile();
  }

  unregister(proxy: GlyphProxyHandle) {
    this.#proxies.delete(proxy);
    this.#visible.delete(proxy);
    this.#leases.forget(proxy);
    if (this.#intent?.proxy === proxy) this.#cancelIntent();
    this.#observer?.unobserve(proxy);
    this.#resizeObserver?.unobserve(proxy);
    this.#sceneOverrides.delete(proxy);
    this.#pendingInputs.delete(proxy);
    this.#pool.forget(proxy);
    for (const slot of this.#slots.values()) if (slot.warm === proxy) this.#unmountScene(slot);
    if (this.#priorityProxy === proxy) this.#priorityProxy = undefined;
    this.#frameSizeDirty = true;
    this.setAttribute('data-glyph-proxy-count', String(this.#proxies.size));
    this.#scheduleReconcile();
  }

  /** Re-read a proxy's declarative scene after its data-scene attribute changes. */
  updateProxyScene(proxy: GlyphProxyHandle) {
    this.#sceneOverrides.delete(proxy);
    this.#scheduleReconcile();
  }

  get activation(): GlyphActivation {
    return this.getAttribute('activation') === 'pointer' ? 'pointer' : 'viewport';
  }

  set activation(value: GlyphActivation) {
    this.setAttribute('activation', value);
  }

  get hoverDelay(): number {
    const raw = Number.parseInt(this.getAttribute('hover-delay') ?? '', 10);
    return Number.isNaN(raw) ? DEFAULT_HOVER_DELAY_MS : Math.max(0, raw);
  }

  /** Request a pointer-activated lease, optionally after a short hover-intent delay. */
  engage(proxy: GlyphProxyHandle, delayMs = 0) {
    if (this.activation !== 'pointer') return;
    if (delayMs > 0 && this.#intent?.proxy === proxy) return;
    this.#cancelIntent();
    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this.#intent = undefined;
        this.#engage(proxy);
      }, delayMs);
      this.#intent = { proxy, timer };
      return;
    }
    this.#engage(proxy);
  }

  cancelIntent(proxy: GlyphProxyHandle) {
    if (this.#intent?.proxy === proxy) this.#cancelIntent();
  }

  #engage(proxy: GlyphProxyHandle) {
    this.#leases.engage(proxy, performance.now());
    this.#priorityProxy = proxy;
    this.#scheduleReconcile();
  }

  #cancelIntent() {
    if (this.#intent !== undefined) clearTimeout(this.#intent.timer);
    this.#intent = undefined;
  }

  #register() {
    if (this.#registeredId && roots.get(this.#registeredId) === this) roots.delete(this.#registeredId);
    if (!this.id) return;
    this.#registeredId = this.id;
    roots.set(this.id, this);
    window.dispatchEvent(new CustomEvent('glyph-root-ready', { detail: { id: this.id } }));
  }

  #discover() {
    for (const node of document.querySelectorAll('glyph-proxy')) {
      const proxy = node as GlyphProxyHandle;
      if (proxy.rootId === this.id) this.register(proxy);
    }
  }

  #maxSlots() {
    const raw = this.getAttribute('max-slots') ?? this.getAttribute('pool');
    if (!raw || raw === 'auto') return 2;
    return Math.max(1, Number.parseInt(raw, 10) || 1);
  }

  #idleTtl() {
    const raw = this.getAttribute('idle-ttl');
    return Math.max(0, Number.parseInt(raw ?? '30000', 10) || 0);
  }

  #maxDpr() {
    const raw = Number.parseFloat(this.getAttribute('max-dpr') ?? '');
    return Number.isNaN(raw) ? DEFAULT_MAX_DPR : Math.max(0.5, raw);
  }

  #syncVisibility() {
    const ranked = rankViewportTargets(
      [...this.#proxies].map((proxy) => {
        const rect = proxy.getBoundingClientRect();
        return { key: proxy, top: rect.top, bottom: rect.bottom, height: rect.height };
      }),
      window.innerHeight,
    );
    this.#visible.clear();
    for (const { key, distance, ratio } of ranked) this.#visible.set(key, { distance, ratio });
    this.#leases.retain(this.#visible.keys());
    // The proxy the reader last acted on keeps its place for as long as it is in view. Giving the place up as
    // soon as its input was delivered let the next scroll take the lease away and the next pointer move take it
    // back, mounting a scene each time.
    if (this.#priorityProxy !== undefined && !this.#visible.has(this.#priorityProxy)) this.#priorityProxy = undefined;
    this.setAttribute('data-glyph-visible-count', String(this.#visible.size));
  }

  #queueVisibilitySync = () => {
    if (this.#visibilityRaf !== 0) return;
    this.#visibilityRaf = requestAnimationFrame(() => {
      this.#visibilityRaf = 0;
      if (!this.isConnected) return;
      this.#syncVisibility();
      this.#scheduleReconcile();
    });
  };

  #rankVisible() {
    const held = new Set<GlyphProxyHandle>();
    for (const slot of this.#slots.values()) if (slot.proxy) held.add(slot.proxy);
    return this.#leases.rank(
      [...this.#visible].map(([key, value]) => ({ key, ...value })),
      this.activation,
      this.#priorityProxy,
      { held, margin: window.innerHeight * LEASE_MARGIN },
    );
  }

  #sceneFor(proxy: GlyphProxyHandle) {
    return this.#sceneOverrides.get(proxy) ?? proxy.scene;
  }

  #scheduleReconcile() {
    if (!this.#started) return;
    this.#reconcilePending = true;
    if (this.#reconciling) return;
    void this.#reconcile();
  }

  async #reconcile() {
    this.#reconciling = true;
    while (this.#reconcilePending && this.isConnected) {
      this.#reconcilePending = false;
      await this.#reconcileVisible();
    }
    this.#reconciling = false;
  }

  async #reconcileVisible() {
    this.#refreshVirtualFrame();
    this.#syncVisibility();
    if (!this.scenesReady()) return;
    const now = performance.now();
    const assignments = this.#pool.reconcile(
      this.#rankVisible().map(([key, priority]) => ({ key, priority })),
      now,
    );
    const desired = new Map<GlyphProxyHandle, GlyphRenderSlot>();
    for (const assignment of assignments) {
      if (!assignment?.key) continue;
      let slot = this.#slots.get(assignment.index);
      if (!slot) {
        slot = await this.#createSlot(assignment);
        if (!slot) continue;
      }
      desired.set(assignment.key, slot);
    }

    for (const slot of this.#slots.values()) {
      if (slot.proxy && desired.get(slot.proxy) !== slot) this.#release(slot, now);
    }

    for (const [proxy, slot] of desired) {
      const isNewProxy = slot.proxy !== proxy;
      const scene = this.#sceneFor(proxy);
      // A proxy returning to the slot that is still warm for it resumes its mounted scene.
      const resumes = isNewProxy && slot.warm === proxy && slot.scene === scene && slot.store !== undefined;
      if (isNewProxy) {
        slot.proxy = proxy;
        slot.warm = undefined;
        slot.inputs.clear();
      }
      const pendingInputs = this.#pendingInputs.get(proxy);
      if (pendingInputs !== undefined) {
        for (const input of pendingInputs.drain()) slot.inputs.push(input);
        this.#pendingInputs.delete(proxy);
      }
      if ((isNewProxy && !resumes) || slot.scene !== scene) this.#render(slot, scene);
      else if (isNewProxy) slot.ticket = proxy.admit(scene);
    }

    for (const proxy of this.#proxies) {
      if (!desired.has(proxy)) proxy.releaseFrame();
    }
    this.#retireIdle(now);
    this.#updateDebugAttributes();
    this.#updateLoop();
  }

  async #createSlot(pool: GlyphPoolSlot<GlyphProxyHandle>) {
    this.#refreshVirtualFrame();
    const rootSurface =
      typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const ownsRenderer = this.#renderer === undefined;
    if (ownsRenderer) {
      this.#surface = rootSurface;
      this.#renderer = new WebGPURenderer({
        alpha: !this.hasAttribute('opaque'),
        antialias: true,
        canvas: rootSurface,
        forceWebGL:
          this.hasAttribute('force-webgl') || new URLSearchParams(window.location.search).get('renderer') === 'webgl',
      });
      // React Three Fiber leaves the shadow map of a renderer it is handed as it finds it.
      this.#renderer.shadowMap.enabled = true;
    }
    const renderer = this.#renderer;
    if (!renderer) return undefined;
    const r3f = createRoot(rootSurface);
    const { dpr, height, width } = this.#frameSize;
    await r3f.configure({
      camera: POOLED_CAMERA,
      dpr,
      frameloop: 'never',
      orthographic: false,
      renderer,
      size: { height, left: 0, top: 0, width },
      scene: { background: null },
    });

    if (ownsRenderer) this.#toneMapping = renderer.toneMapping;
    const backend = renderer.backend as typeof renderer.backend & { isWebGPUBackend?: boolean };
    this.setAttribute('data-glyph-backend', backend.isWebGPUBackend ? 'webgpu' : 'webgl');

    if (!this.isConnected) {
      r3f.unmount();
      if (ownsRenderer) renderer.dispose();
      return undefined;
    }

    const slot: GlyphRenderSlot = {
      pool,
      r3f,
      store: undefined,
      camera: undefined,
      proxy: undefined,
      warm: undefined,
      scene: undefined,
      inputs: new GlyphInputStream(),
      frame: new GlyphFrameSettings(),
      ready: false,
      resizing: false,
      resizeToken: 0,
      renderToken: 0,
      ticket: undefined,
      size: this.#frameSize,
    };
    this.#slots.set(pool.index, slot);
    this.setAttribute('data-glyph-slot-count', String(this.#slots.size));
    if (!this.#readyEventSent) {
      this.#readyEventSent = true;
      this.dispatchEvent(new CustomEvent('glyph-ready'));
    }
    return slot;
  }

  #release(slot: GlyphRenderSlot, now: number) {
    // The scene stays mounted: no proxy means the page loop no longer advances it, so it is paused, not torn down.
    const proxy = slot.proxy;
    proxy?.releaseFrame();
    slot.proxy = undefined;
    slot.warm = proxy;
    slot.inputs.clear();
    if (proxy) this.#pool.release(proxy, now);
  }

  #unmountScene(slot: GlyphRenderSlot) {
    slot.warm = undefined;
    slot.scene = undefined;
    slot.ready = false;
    slot.renderToken += 1;
    slot.r3f.render(null);
    slot.store = undefined;
  }

  #retireIdle(now: number) {
    if (this.#retireTimer !== undefined) clearTimeout(this.#retireTimer);
    this.#retireTimer = undefined;
    const ttl = this.#idleTtl();
    const retired = this.#pool.retireIdle(now, ttl, [0]);
    for (const poolSlot of retired) {
      const slot = this.#slots.get(poolSlot.index);
      slot?.r3f.unmount();
      this.#slots.delete(poolSlot.index);
    }
    this.setAttribute('data-glyph-slot-count', String(this.#slots.size));
    const delay = this.#pool.nextRetirementDelay(now, ttl, [0]);
    if (delay !== undefined) {
      this.#retireTimer = setTimeout(
        () => {
          this.#retireTimer = undefined;
          this.#scheduleReconcile();
        },
        Math.ceil(delay) + 1,
      );
    }
  }

  #render(slot: GlyphRenderSlot, scene: string) {
    const token = beginGlyphRender(slot);
    this.#resetSlot(slot);
    slot.scene = scene;
    // The incoming scene states its own settings; nothing the last scene asked for carries over.
    slot.frame = new GlyphFrameSettings();
    slot.ticket = slot.proxy?.admit(scene);
    this.setAttribute('data-glyph-mounts', String(++this.#mounts));
    slot.store = slot.r3f.render(
      createElement(
        Fragment,
        null,
        createElement(GlyphSlotPresenter, { present: (state) => this.#presentSlot(slot, state) }),
        createElement(
          Suspense,
          { fallback: null },
          this.createScene({
            frame: slot.frame,
            inputs: slot.inputs,
            onReady: () => this.#markReady(slot, token),
            scene,
          }),
        ),
      ),
    );
    this.#updateDebugAttributes();
  }

  /**
   * A pooled root outlives the scenes it shows. Before it takes another one, the camera and viewport are put
   * back to what every scene is told to expect, whatever the last scene did to them. The outgoing scene is
   * replaced in the same commit as the incoming one, not unmounted first: scenes share fonts, and a font whose
   * last user unmounts is disposed before a scene mounted a moment later can retain it.
   */
  #resetSlot(slot: GlyphRenderSlot) {
    const store = slot.store;
    if (store === undefined) return;
    const state = store.getState();
    const camera = slot.camera ?? state.camera;
    slot.camera = camera;
    camera.position.set(...POOLED_CAMERA.position);
    camera.quaternion.identity();
    camera.scale.set(1, 1, 1);
    camera.zoom = 1;
    if (camera instanceof PerspectiveCamera) {
      camera.fov = POOLED_CAMERA.fov;
      camera.near = POOLED_CAMERA.near;
      camera.far = POOLED_CAMERA.far;
      camera.aspect = slot.size.width / slot.size.height;
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    if (state.camera !== camera) state.set({ camera });
    state.setSize(slot.size.width, slot.size.height, 0, 0);
  }

  #markReady(slot: GlyphRenderSlot, token: number) {
    if (!completeGlyphRender(slot, token)) return;
    this.#updateLoop();
  }

  #resize() {
    this.setAttribute('data-glyph-resizing', '');
    this.#frameSizeDirty = true;
    this.#refreshVirtualFrame();
    if (this.#resizeTimer !== undefined) clearTimeout(this.#resizeTimer);
    this.#resizeTimer = setTimeout(() => {
      this.#resizeTimer = undefined;
      this.removeAttribute('data-glyph-resizing');
    }, RESIZE_SETTLE_MS);
  }

  #onObservedResize = () => {
    this.#resize();
    this.#queueVisibilitySync();
  };

  #onWindowResize = () => {
    this.#resize();
    this.#queueVisibilitySync();
  };

  #onWindowScroll = () => {
    this.#queueVisibilitySync();
  };

  #measureVirtualFrame() {
    const dpr = Math.min(window.devicePixelRatio || 1, this.#maxDpr());
    return largestGlyphSurface(
      [...this.#proxies].map((proxy) => {
        const rect = proxy.getBoundingClientRect();
        return {
          dpr,
          height: Math.max(1, Math.round(rect.height)),
          width: Math.max(1, Math.round(rect.width)),
        };
      }),
    );
  }

  #configureSlot(slot: GlyphRenderSlot, size: GlyphSurfaceSize) {
    if (slot.size.width === size.width && slot.size.height === size.height && slot.size.dpr === size.dpr) return;
    slot.size = size;
    const token = ++slot.resizeToken;
    slot.resizing = true;
    void slot.r3f
      .configure({
        dpr: size.dpr,
        frameloop: 'never',
        size: { height: size.height, left: 0, top: 0, width: size.width },
      })
      .finally(() => {
        if (token !== slot.resizeToken) return;
        slot.resizing = false;
        this.#updateLoop();
      });
  }

  #refreshVirtualFrame() {
    if (!this.#frameSizeDirty) return;
    const next = this.#measureVirtualFrame();
    if (
      this.#frameSize.width === next.width &&
      this.#frameSize.height === next.height &&
      this.#frameSize.dpr === next.dpr
    ) {
      this.#frameSizeDirty = false;
      return;
    }
    this.#frameSize = next;
    this.#frameSizeDirty = false;
    this.#renderer?.setDrawingBufferSize(next.width, next.height, next.dpr);
    for (const slot of this.#slots.values()) this.#configureSlot(slot, next);
    this.setAttribute('data-glyph-frame', `${next.width}x${next.height}@${next.dpr}`);
  }

  #presentSlot(slot: GlyphRenderSlot, state: GlyphSlotPresentationState) {
    const renderer = this.#renderer;
    const surface = this.#surface;
    const proxy = slot.proxy;
    if (!renderer || !surface || !proxy || !slot.ready || slot.resizing) return;
    // A slot's frame goes only to the proxy that asked for the scene it holds. Between a proxy being given
    // another scene and the slot taking it, the slot still holds the old one.
    const scene = slot.scene;
    const ticket = slot.ticket;
    if (scene === undefined || ticket === undefined || scene !== this.#sceneFor(proxy)) return;
    renderer.setViewport(0, 0, this.#frameSize.width, this.#frameSize.height);
    // One renderer draws every scene in turn, so each frame is drawn under its own scene's settings. A scene that
    // wrote to the renderer directly would change how the scenes beside it are drawn.
    renderer.toneMapping = slot.frame.toneMapping ?? this.#toneMapping;
    renderGlyphPresentation(renderer, state);
    const copyStartedAt = performance.now();
    proxy.copy(surface, this.#frameSize, this.hasAttribute('opaque'), ticket);
    const copyElapsed = performance.now() - copyStartedAt;
    this.#copyMs = this.#copyMs === 0 ? copyElapsed : this.#copyMs * 0.8 + copyElapsed * 0.2;
  }

  #updateLoop() {
    const shouldRun =
      this.#eventQueue.length > 0 ||
      [...this.#slots.values()].some((slot) => slot.proxy && slot.ready && !slot.resizing);
    if (!shouldRun) {
      this.#running = false;
      this.#previousRenderedAt = -Infinity;
      cancelAnimationFrame(this.#raf);
      return;
    }
    if (this.#running) return;
    this.#running = true;
    this.#raf = requestAnimationFrame(this.#tick);
  }

  #tick = (timestamp: number) => {
    if (!this.#started) {
      this.#running = false;
      return;
    }
    this.#drainEvents();
    // Every animation frame is rendered. A frame is the display's own interval, and holding the page to a fixed
    // rate by skipping frames drops one whenever the display delivers a frame a moment early, which it does often.
    if (this.#previousRenderedAt !== -Infinity) {
      const elapsed = timestamp - this.#previousRenderedAt;
      this.#frameMs = this.#frameMs === 0 ? elapsed : this.#frameMs * 0.8 + elapsed * 0.2;
    }
    this.#previousRenderedAt = timestamp;
    const activeSlots = [...this.#slots.values()].filter(
      (slot): slot is GlyphRenderSlot & { store: GlyphR3fStore } =>
        slot.proxy !== undefined && slot.store !== undefined,
    );
    this.#refreshVirtualFrame();
    if (this.#statsEnabled) this.#renderer?.info.reset();
    // Step every logical root once, in this one task. Each root owns a render-phase presenter which renders
    // and hands its frame over immediately, before the following root renders into the shared host surface.
    advancePooledRoots(
      activeSlots.map((slot) => slot.store),
      timestamp,
    );
    if (this.#statsEnabled) this.#drawCalls = this.#renderer?.info.render.drawCalls ?? 0;
    this.#publishStats(timestamp);
    this.#running = false;
    this.#updateLoop();
  };

  #mountStatsPanel() {
    const panel = document.createElement('div');
    panel.setAttribute('data-glyph-stats', '');
    panel.setAttribute('aria-live', 'polite');
    panel.style.cssText = [
      'position:fixed',
      'z-index:2147483647',
      'top:0.75rem',
      'right:0.75rem',
      'min-width:12rem',
      'padding:0.65rem 0.75rem',
      'border:1px solid rgb(148 163 184 / 30%)',
      'border-radius:0.6rem',
      'background:rgb(3 7 18 / 88%)',
      'box-shadow:0 10px 30px rgb(0 0 0 / 35%)',
      'color:#dbeafe',
      'font:12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace',
      'pointer-events:none',
      'white-space:pre',
      'backdrop-filter:blur(8px)',
    ].join(';');
    document.body.append(panel);
    this.#statsPanel = panel;
    this.#setStatsVisibility();
    this.#publishStats(performance.now(), true);
  }

  #toggleStats = (event: KeyboardEvent) => {
    if (event.code !== 'KeyG' || !event.altKey || !event.ctrlKey || !event.shiftKey || event.repeat) return;
    this.#statsEnabled = !this.#statsEnabled;
    if (this.#statsEnabled && this.#statsPanel === undefined) this.#mountStatsPanel();
    this.#setStatsVisibility();
    if (this.#statsEnabled) this.#publishStats(performance.now(), true);
  };

  #setStatsVisibility() {
    if (this.#statsPanel) this.#statsPanel.hidden = !this.#statsEnabled;
  }

  #publishStats(timestamp: number, force = false) {
    if (!this.#statsEnabled || (!force && timestamp - this.#lastStatsAt < STATS_INTERVAL_MS)) return;
    this.#lastStatsAt = timestamp;
    const active = [...this.#slots.values()].filter((slot) => slot.proxy !== undefined).length;
    const stats: GlyphRenderStats = Object.freeze({
      active,
      idle: this.#slots.size - active,
      poolSize: this.#slots.size,
      poolLimit: this.#maxSlots(),
      copyMs: this.#copyMs,
      drawCalls: this.#drawCalls,
      frameMs: this.#frameMs,
      fps: this.#frameMs > 0 ? 1000 / this.#frameMs : 0,
    });
    this.dispatchEvent(
      new CustomEvent<GlyphRenderStats>('glyph-stats', { bubbles: true, composed: true, detail: stats }),
    );
    if (this.#statsPanel) {
      this.#statsPanel.textContent = [
        'glyph render pool',
        `active     ${stats.active}`,
        `idle       ${stats.idle}`,
        `pool       ${stats.poolSize}/${stats.poolLimit}`,
        `copy       ${stats.copyMs.toFixed(2)} ms`,
        `draws      ${stats.drawCalls}`,
        `frame      ${stats.frameMs.toFixed(1)} ms`,
        `fps        ${stats.fps.toFixed(0)}`,
        '',
        'Ctrl+Alt+Shift+G to hide',
      ].join('\n');
    }
  }

  #drainEvents() {
    const events = this.#eventQueue.splice(0);
    for (const message of events) {
      if (message.type === 'input' && isGlyphSceneInput(message.payload)) {
        const targets = this.#targetProxies(message.target);
        for (const proxy of targets) {
          const slot = [...this.#slots.values()].find((candidate) => candidate.proxy === proxy);
          if (slot !== undefined) {
            slot.inputs.push(message.payload);
            this.setAttribute(
              'data-glyph-last-input',
              `${message.sequence}:${proxy.channelId}:${slot.scene ?? ''}:${message.payload.type}`,
            );
          } else {
            let pending = this.#pendingInputs.get(proxy);
            if (pending === undefined) {
              pending = new GlyphInputStream();
              this.#pendingInputs.set(proxy, pending);
            }
            pending.push(message.payload);
            this.#priorityProxy = proxy;
            this.#scheduleReconcile();
          }
        }
      } else if (message.type === 'scene' && isGlyphSceneChange(message.payload)) {
        const targets = this.#targetProxies(message.target);
        const target = targets.find((proxy) => this.#visible.has(proxy)) ?? targets[0];
        if (target) {
          this.#sceneOverrides.set(target, message.payload.scene);
          const slot = [...this.#slots.values()].find((candidate) => candidate.proxy === target);
          if (slot) this.#render(slot, message.payload.scene);
        }
      } else {
        const detail = Object.freeze(message);
        this.dispatchEvent(new CustomEvent('glyph-message', { bubbles: true, composed: true, detail }));
        for (const proxy of this.#targetProxies(message.target)) {
          proxy.dispatchEvent(new CustomEvent('glyph-message', { detail }));
        }
      }
    }
  }

  #targetProxies(target: GlyphChannelTarget) {
    if (target === 'all') return [...this.#proxies];
    if (target === 'root') {
      const mostVisible = this.#rankVisible()[0]?.[0];
      return mostVisible === undefined ? [...this.#proxies].slice(0, 1) : [mostVisible];
    }
    if (target.rootId && target.rootId !== this.id) return [];
    if (target.proxyId) return [...this.#proxies].filter((proxy) => proxy.channelId === target.proxyId);
    return [...this.#proxies];
  }

  #deliverOutbound(messages: readonly GlyphOutboundMessage[]) {
    for (const message of messages) {
      const target =
        typeof message.target === 'object' && !message.target.rootId
          ? { ...message.target, rootId: this.id }
          : message.target;
      this.#eventQueue.push({
        channel: 'glyph',
        version: 1,
        sequence: ++this.#sequence,
        type: message.type,
        source: this.id || this.#instanceId,
        target,
        payload: message.payload,
        timestamp: performance.now(),
      });
    }
    this.#updateLoop();
  }

  #updateDebugAttributes() {
    const active = [...this.#slots.values()].filter((slot) => slot.proxy);
    this.setAttribute('data-glyph-active-count', String(active.length));
    this.setAttribute(
      'data-glyph-warm-count',
      String([...this.#slots.values()].filter((slot) => slot.warm !== undefined).length),
    );
    this.setAttribute('data-glyph-pool-limit', String(this.#maxSlots()));
    if (active.length) {
      this.setAttribute('data-glyph-active-proxy', active[0]?.scene ?? 'default');
      this.setAttribute('data-glyph-scene', active.map((slot) => slot.scene ?? 'default').join(','));
    } else {
      this.removeAttribute('data-glyph-active-proxy');
      this.removeAttribute('data-glyph-scene');
    }
  }
}

function isGlyphSceneChange(value: unknown): value is { scene: string } {
  return typeof value === 'object' && value !== null && 'scene' in value && typeof value.scene === 'string';
}

/**
 * One scene's window on the page.
 *
 * `data-glyph-state` is `poster` until the first frame arrives (the `poster` image, or the element's own
 * background, shows), `entering` for the frame the canvas fades in on, `live` while frames are streamed into
 * it, and `held` once its lease ends: the canvas keeps the last frame it was given and stops updating.
 */
export class GlyphProxyElement extends HTMLElement {
  static observedAttributes = ['root', 'data-scene', 'aspect', 'width', 'height', 'poster', 'fade'];

  #canvas: HTMLCanvasElement | undefined;
  #poster: HTMLImageElement | undefined;
  #fadeInRaf = 0;
  #hasFrame = false;
  #frameCount = 0;
  #frameScene: string | undefined;
  #presenter: GlyphPresenter | undefined;
  #root: GlyphOffscreenRootElement | undefined;
  #instanceId = `glyph-proxy-${++proxyInstanceId}`;
  #gate = new GlyphFrameGate(this.#instanceId);
  #onRootReady = () => this.#bind();

  get rootId() {
    return this.getAttribute('root') ?? this.closest('[data-glyph-root]')?.id;
  }

  get scene() {
    return this.getAttribute('data-scene') ?? 'default';
  }

  get channelId() {
    return this.id || this.#instanceId;
  }

  connectedCallback() {
    this.setAttribute('data-glyph-proxy', '');
    this.#hasFrame = false;
    this.setAttribute('data-glyph-state', 'poster');
    if (!this.hasAttribute('role')) this.setAttribute('role', 'img');
    this.#applySize();

    // The poster and the canvas live in a shadow tree: the page's own renderer (the docs are a hydrated React
    // tree) never sees children it did not write, so upgrading a proxy cannot cause a hydration mismatch.
    const shadow = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    if (this.#canvas === undefined) {
      const style = document.createElement('style');
      style.textContent = PROXY_SHADOW_CSS;
      this.#canvas = document.createElement('canvas');
      this.#canvas.setAttribute('aria-hidden', 'true');
      this.#canvas.style.opacity = '0';
      shadow.append(style, this.#canvas);
    }
    this.#applyFade();
    this.#applyPoster();
    this.addEventListener('pointerenter', this.#sendPointerEnter);
    this.addEventListener('pointermove', this.#sendPointer);
    this.addEventListener('pointerdown', this.#sendPointerDown);
    this.addEventListener('pointerup', this.#sendPointerUp);
    this.addEventListener('pointercancel', this.#sendPointerUp);
    this.addEventListener('pointerleave', this.#sendPointerLeave);
    this.addEventListener('focus', this.#sendFocus);
    this.addEventListener('keydown', this.#sendKeyDown);
    if (
      !this.hasAttribute('tabindex') &&
      (this.getAttribute('role') === 'textbox' || this.getAttribute('role') === 'button')
    ) {
      this.tabIndex = 0;
    }
    window.addEventListener('glyph-root-ready', this.#onRootReady);
    this.#bind();
  }

  disconnectedCallback() {
    cancelAnimationFrame(this.#fadeInRaf);
    this.#fadeInRaf = 0;
    this.#root?.unregister(this);
    this.#root = undefined;
    this.removeEventListener('pointerenter', this.#sendPointerEnter);
    this.removeEventListener('pointermove', this.#sendPointer);
    this.removeEventListener('pointerdown', this.#sendPointerDown);
    this.removeEventListener('pointerup', this.#sendPointerUp);
    this.removeEventListener('pointercancel', this.#sendPointerUp);
    this.removeEventListener('pointerleave', this.#sendPointerLeave);
    this.removeEventListener('focus', this.#sendFocus);
    this.removeEventListener('keydown', this.#sendKeyDown);
    window.removeEventListener('glyph-root-ready', this.#onRootReady);
  }

  attributeChangedCallback(name: string, previous: string | null, value: string | null) {
    if (!this.isConnected) return;
    if (name === 'data-scene') {
      // A page that keeps this element and gives it another scene must not show the old scene's last frame.
      if (previous !== value) this.#dropFrame();
      this.#root?.updateProxyScene(this);
      this.#applyPoster();
    }
    if (name === 'aspect' || name === 'width' || name === 'height') this.#applySize();
    if (name === 'poster') this.#applyPoster();
    if (name === 'fade') this.#applyFade();
    this.#bind();
  }

  bind(root: GlyphOffscreenRootElement) {
    if (this.#root === root) return;
    this.#root?.unregister(this);
    this.#root = root;
    this.#applyPoster();
  }

  /** Re-read the poster after the root's `posters` base changed. */
  refreshPoster() {
    this.#applyPoster();
  }

  /** The lease ended: stop at the last frame. A proxy that never received one keeps showing its poster. */
  releaseFrame() {
    this.#gate.close();
    cancelAnimationFrame(this.#fadeInRaf);
    this.#fadeInRaf = 0;
    if (!this.#hasFrame) {
      this.setAttribute('data-glyph-state', 'poster');
      return;
    }
    // An interrupted fade-in still ends on the frame it was fading to.
    if (this.#canvas) this.#canvas.style.opacity = '1';
    this.setAttribute('data-glyph-state', 'held');
  }

  #dropFrame() {
    cancelAnimationFrame(this.#fadeInRaf);
    this.#fadeInRaf = 0;
    this.#hasFrame = false;
    if (this.#canvas) this.#canvas.style.opacity = '0';
    this.setAttribute('data-glyph-state', 'poster');
  }

  /** How many frames this proxy has been given since it connected; the site's browser checks read it. */
  get frameCount() {
    return this.#frameCount;
  }

  /** The scene the last frame given to this proxy was rendered from. */
  get frameScene() {
    return this.#frameScene;
  }

  /** Take a lease on a scene: only frames delivered under the ticket this returns are drawn. */
  admit(scene: string): GlyphFrameTicket {
    return this.#gate.admit(scene);
  }

  copy(
    surface: OffscreenCanvas | HTMLCanvasElement,
    frame: GlyphSurfaceSize,
    opaque: boolean,
    ticket: GlyphFrameTicket,
  ) {
    const canvas = this.#canvas;
    // Checked here, at delivery: the frame is drawn only if it is still the one this proxy is waiting for.
    if (!canvas || !this.#gate.accepts(ticket)) return;
    const resolved = presentSurface(canvas, this.#presenter, surface, frame, opaque);
    if (!resolved) return;
    this.#presenter = resolved;
    this.#frameCount += 1;
    this.#frameScene = ticket.scene;
    this.#showFrame();
  }

  #showFrame() {
    const state = this.getAttribute('data-glyph-state');
    if (state === 'live' || state === 'entering') return;
    const canvas = this.#canvas;
    if (!canvas) return;
    if (this.#hasFrame) {
      // The held frame is already on screen; the new one replaces it in place.
      this.setAttribute('data-glyph-state', 'live');
      return;
    }
    this.#hasFrame = true;
    this.setAttribute('data-glyph-state', 'entering');
    // The first frame is in the canvas at opacity 0; start the transition on the next frame so it runs.
    this.#fadeInRaf = requestAnimationFrame(() => {
      this.#fadeInRaf = 0;
      if (!this.isConnected || this.getAttribute('data-glyph-state') !== 'entering') return;
      this.setAttribute('data-glyph-state', 'live');
      canvas.style.opacity = '1';
    });
  }

  #applyFade() {
    if (this.#canvas) this.#canvas.style.transition = `opacity ${this.getAttribute('fade') ?? '180'}ms linear`;
  }

  #applyPoster() {
    // An upgrade reports the element's attributes before it connects; the shadow tree is built on connection.
    const canvas = this.#canvas;
    if (canvas === undefined) return;
    const source = this.getAttribute('poster') ?? this.#root?.posterFor(this.scene) ?? null;
    if (source === null || source === '') {
      this.#poster?.remove();
      this.#poster = undefined;
      return;
    }
    let poster = this.#poster;
    if (poster === undefined) {
      poster = document.createElement('img');
      poster.setAttribute('aria-hidden', 'true');
      poster.alt = '';
      poster.decoding = 'async';
      poster.loading = 'lazy';
      poster.draggable = false;
      this.#poster = poster;
      canvas.before(poster);
    }
    if (poster.getAttribute('src') !== source) poster.src = source;
  }

  #bind() {
    const root = this.rootId ? roots.get(this.rootId) : undefined;
    if (root) root.register(this);
    else if (this.#root) {
      this.#root.unregister(this);
      this.#root = undefined;
    }
  }

  #applySize() {
    this.style.aspectRatio = this.getAttribute('aspect') ?? '';
    this.style.width = this.getAttribute('width') ?? '';
    this.style.height = this.getAttribute('height') ?? '';
  }

  #sendPointerEnter = (event: PointerEvent) => {
    this.#root?.engage(this, event.pointerType === 'mouse' ? this.#root.hoverDelay : 0);
  };

  #sendFocus = () => {
    this.#root?.engage(this);
  };

  #sendPointer = (event: PointerEvent) => {
    const rect = this.getBoundingClientRect();
    const point = this.#root?.mapProxyPoint(this, {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
    this.#root?.sendInput(
      {
        type: 'pointermove',
        buttons: event.buttons,
        pointerId: event.pointerId,
        value: event.pointerType,
        x: point?.x ?? event.clientX - rect.left,
        y: point?.y ?? event.clientY - rect.top,
      },
      { proxyId: this.channelId },
    );
  };

  #sendPointerDown = (event: PointerEvent) => {
    this.#root?.engage(this);
    this.focus({ preventScroll: true });
    this.setPointerCapture(event.pointerId);
    const rect = this.getBoundingClientRect();
    const point = this.#root?.mapProxyPoint(this, {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
    this.#root?.sendInput(
      {
        type: 'pointerdown',
        buttons: event.buttons,
        pointerId: event.pointerId,
        value: event.pointerType,
        x: point?.x ?? event.clientX - rect.left,
        y: point?.y ?? event.clientY - rect.top,
      },
      { proxyId: this.channelId },
    );
  };

  #sendPointerUp = (event: PointerEvent) => {
    if (this.hasPointerCapture(event.pointerId)) this.releasePointerCapture(event.pointerId);
    const rect = this.getBoundingClientRect();
    const point = this.#root?.mapProxyPoint(this, {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
    this.#root?.sendInput(
      {
        type: event.type,
        buttons: event.buttons,
        pointerId: event.pointerId,
        value: event.pointerType,
        x: point?.x ?? event.clientX - rect.left,
        y: point?.y ?? event.clientY - rect.top,
      },
      { proxyId: this.channelId },
    );
  };

  #sendPointerLeave = (event: PointerEvent) => {
    this.#root?.cancelIntent(this);
    this.#root?.sendInput(
      {
        type: 'pointerleave',
        buttons: event.buttons,
        pointerId: event.pointerId,
        value: event.pointerType,
      },
      { proxyId: this.channelId },
    );
  };

  #sendKeyDown = (event: KeyboardEvent) => {
    // Keys a scene handles must not also scroll the page or leave it. A text field takes the editing keys too.
    const editing = this.getAttribute('role') === 'textbox';
    const handled = editing ? TEXTBOX_KEYS : SCENE_KEYS;
    if (handled.has(event.key) && !event.metaKey && !event.ctrlKey) event.preventDefault();
    this.#root?.engage(this);
    if (this.getAttribute('role') === 'button' && (event.key === 'Enter' || event.key === ' ')) {
      const rect = this.getBoundingClientRect();
      const point = this.#root?.mapProxyPoint(this, { x: rect.width / 2, y: rect.height / 2 });
      this.#root?.sendInput(
        {
          type: 'pointerdown',
          value: 'keyboard',
          x: point?.x ?? rect.width / 2,
          y: point?.y ?? rect.height / 2,
        },
        { proxyId: this.channelId },
      );
      return;
    }
    this.#root?.sendInput({ type: 'keydown', value: event.key }, { proxyId: this.channelId });
  };
}

const SCENE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Backspace', ' ']);
const TEXTBOX_KEYS = new Set([...SCENE_KEYS, 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', 'Delete']);

/**
 * The canvas is the complete page-level frame, centered; the host's own box is the clipping window.
 *
 * A `fit='cover'` proxy scales that frame to its own width, and the frame is at least as tall as the proxy, so what
 * it shows is the frame's full width and a centred band of its height. Its poster is laid out the same way, full
 * width and centred, so a still of another shape than the box keeps the scale the first live frame will have. A
 * proxy that shows the frame unscaled, but whose scene lays itself out to the frame's width, asks for the same
 * with `poster-fit='width'`.
 */
const PROXY_SHADOW_CSS = `
:host { display: block; position: relative; overflow: hidden; contain: layout paint; }
img, canvas { position: absolute; display: block; max-width: none; margin: 0; pointer-events: none; user-select: none; }
img { inset: 0; width: 100%; height: 100%; object-fit: cover; }
canvas { top: 50%; left: 50%; transform: translate(-50%, -50%); }
:host([fit='cover']) img, :host([poster-fit='width']) img { inset: 50% auto auto 0; height: auto; transform: translateY(-50%); }
:host([fit='cover']) canvas { top: 0; left: 0; width: 100% !important; height: 100% !important; transform: none; object-fit: cover; }
`;

/**
 * Hands the host's frame to a proxy.
 *
 * Every proxy of a root is presented from one shared surface, which the host renders the next scene into straight
 * after, in the same task. The frame is taken off the surface with `transferToImageBitmap` and becomes the
 * contents of the proxy's `bitmaprenderer` canvas: no pixel is copied, and the surface is left a new frame for the
 * next scene. `examples/public/diagnostics/shared-surface.html` (served at
 * `/examples/diagnostics/shared-surface.html`) checks this path, and the two that copy, in the browser it is opened
 * in. A surface must never be read with `drawImage(surface)` here: WebKit answers a second read in one task with
 * the first frame.
 */
function presentSurface(
  canvas: HTMLCanvasElement,
  presenter: GlyphPresenter | undefined,
  surface: OffscreenCanvas | HTMLCanvasElement,
  frame: GlyphSurfaceSize,
  opaque: boolean,
): GlyphPresenter | undefined {
  const transferable =
    typeof OffscreenCanvas === 'function' &&
    surface instanceof OffscreenCanvas &&
    typeof surface.transferToImageBitmap === 'function';
  const pixelWidth = Math.max(1, Math.round(frame.width * frame.dpr));
  const pixelHeight = Math.max(1, Math.round(frame.height * frame.dpr));
  // A surface of another size than the frame was rendered before a resize; it is not this proxy's. The renderer
  // rounds its buffer down where this rounds to nearest, so a pixel of difference is the same size.
  if (Math.abs(surface.width - pixelWidth) > 1 || Math.abs(surface.height - pixelHeight) > 1) return presenter;
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  canvas.style.width = `${frame.width}px`;
  canvas.style.height = `${frame.height}px`;

  // Every proxy consumes the same complete frame. The bitmap-renderer path transfers ownership directly; HTML
  // performs the centered crop without another pixel blit.
  const resolved =
    presenter ??
    (transferable
      ? (canvas.getContext('bitmaprenderer', { alpha: !opaque }) ?? undefined)
      : (canvas.getContext('2d', { alpha: !opaque }) ?? undefined));
  if (resolved === undefined) return undefined;
  if (transferable && 'transferFromImageBitmap' in resolved) {
    resolved.transferFromImageBitmap(surface.transferToImageBitmap());
  } else if ('drawImage' in resolved) {
    resolved.imageSmoothingEnabled = false;
    if (!opaque) resolved.clearRect(0, 0, pixelWidth, pixelHeight);
    if (transferable) {
      const bitmap = surface.transferToImageBitmap();
      resolved.drawImage(bitmap, 0, 0);
      bitmap.close();
    } else {
      // Only where there is no OffscreenCanvas, and so one visible canvas per root to read.
      resolved.drawImage(surface, 0, 0);
    }
  }
  return resolved;
}

export class GlyphSceneControlElement extends HTMLElement {
  #root: GlyphOffscreenRootElement | undefined;
  #onRootReady = () => this.#bind();

  get rootId() {
    return this.getAttribute('root') ?? undefined;
  }

  get proxyId() {
    return this.getAttribute('proxy') ?? this.getAttribute('target') ?? undefined;
  }

  connectedCallback() {
    this.setAttribute('role', 'button');
    this.tabIndex = 0;
    this.addEventListener('click', this.#activate);
    this.addEventListener('keydown', this.#onKeyDown);
    window.addEventListener('glyph-root-ready', this.#onRootReady);
    this.#bind();
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.#activate);
    this.removeEventListener('keydown', this.#onKeyDown);
    window.removeEventListener('glyph-root-ready', this.#onRootReady);
  }

  #bind() {
    if (!this.rootId) return;
    const root = roots.get(this.rootId);
    if (root) this.#root = root;
  }

  #onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.#activate();
    }
  };

  #activate = () => {
    const scene = this.getAttribute('data-scene');
    const action = this.getAttribute('data-action');
    const target = this.proxyId ? { proxyId: this.proxyId } : 'root';
    if (scene) this.#root?.setScene(scene, target);
    this.#root?.sendInput({ type: 'control', value: action ?? scene ?? this.textContent ?? '' }, target);
    this.dispatchEvent(new CustomEvent('glyph-control', { bubbles: true, detail: { action, scene } }));
  };
}

const pages = new ExplainerPageRegistry();

/**
 * The docs root. `data-explainer-page` names the sections its proxies draw from; they are fetched when the root
 * connects or is given other names, and until they are here every proxy shows its poster.
 */
class GlyphExplainerRootElement extends GlyphOffscreenRootElement {
  static override observedAttributes = [...GlyphOffscreenRootElement.observedAttributes, 'data-explainer-page'];

  /** The section names last asked for, so one change of names is one request. */
  #wanted: string | undefined;

  override connectedCallback() {
    super.connectedCallback();
    this.#loadPages();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#wanted = undefined;
  }

  override attributeChangedCallback(name: string) {
    if (name === 'data-explainer-page' && this.isConnected) {
      this.invalidateScenes();
      this.#loadPages();
    }
    super.attributeChangedCallback(name);
  }

  protected override scenesReady() {
    return pages.has(this.#names());
  }

  protected createScene(props: GlyphSceneProps) {
    const definitions = this.#names().flatMap((name) => pages.get(name) ?? []);
    const [first] = definitions;
    if (first === undefined) throw new TypeError('glyph-explainer-root needs a data-explainer-page');
    // A root may name several sections; a scene is looked up in the order they are named.
    const owner = definitions.find((definition) => Object.hasOwn(definition.scenes, props.scene));
    return createElement(owner?.scenes[props.scene] ?? first.fallback, props);
  }

  #names() {
    return explainerPageNames(this.dataset.explainerPage);
  }

  #loadPages() {
    const names = this.#names();
    const wanted = names.join(' ');
    // An upgrade reports the attribute and then connects; both ask for the same sections.
    if (wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.removeAttribute('data-glyph-error');
    if (names.length === 0 || pages.has(names)) return;
    pages.ensure(names).then(
      () => {
        if (this.isConnected && this.#wanted === wanted) this.requestReconcile();
      },
      (error: unknown) => {
        if (this.#wanted !== wanted) return;
        // The page keeps its posters. A name with no bundle is an authoring mistake, so it is reported, once.
        this.#wanted = undefined;
        this.setAttribute('data-glyph-error', 'pages');
        console.error(error);
      },
    );
  }
}

export { explainerPageNames } from './page-registry';

/** Name the function that fetches a section the first time a root asks for it. */
export function setExplainerPageLoader(load: ExplainerPageLoader) {
  pages.setLoader(load);
}

/** Start fetching sections before any root asks, for the roots already in the document. */
export function preloadExplainerPages(names: readonly string[]) {
  // A root that names these reports the failure itself when it connects.
  pages.ensure(names).catch(() => undefined);
}

/** Install page definitions already in hand, then define the custom elements. */
export function installExplainerPages(definitions: ReadonlyMap<string, ExplainerPageDefinition> = new Map()) {
  pages.install(definitions);
  // Nothing is upgraded at import: a server-rendered page finishes loading before any element touches its host.
  if (!customElements.get('glyph-explainer-root')) {
    customElements.define('glyph-explainer-root', GlyphExplainerRootElement);
  }
  if (!customElements.get('glyph-proxy')) customElements.define('glyph-proxy', GlyphProxyElement);
  if (!customElements.get('glyph-scene-control')) {
    customElements.define('glyph-scene-control', GlyphSceneControlElement);
  }
}
