import type * as HappyDomPackage from 'happy-dom';
import type * as VuePackage from 'vue';
import type * as TresPackage from '@tresjs/core';
import type * as GlyphVue from '@pmndrs/glyph/vue';

import { openConsumer, type GlyphFont } from './consumer.ts';
import {
  committedRevision,
  drawnGlyphs,
  publishThreeFrame,
  type Adapter,
  type AdapterScene,
  type Label,
  type RetainedText,
} from './scene.ts';

const domGlobals = [
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'HTMLCanvasElement',
  'ResizeObserver',
  'MutationObserver',
  'SVGElement',
  'Text',
  'Comment',
  'DocumentFragment',
  'ShadowRoot',
  'navigator',
  'matchMedia',
  'getComputedStyle',
] as const;

/**
 * Vue through a real `TresCanvas`, mounted into happy-dom as the package's `vue-tres-host.mjs` test host does. The stub
 * renderer has no `isRenderer`, so Tres skips GPU setup; frames are requested but never scheduled (no timer-backed
 * `requestAnimationFrame`), and each commit is published by one explicit Three frame on Tres's scene.
 */
export async function loadVueAdapter(): Promise<Adapter> {
  const consumer = await openConsumer('pinned');
  const { Window } = await consumer.import<typeof HappyDomPackage>('happy-dom');
  const window = new Window({ width: 640, height: 480 });
  const globals = globalThis as unknown as Record<string, unknown>;
  const source = window as unknown as Record<string, unknown>;
  for (const key of domGlobals) {
    if (globals[key] !== undefined || source[key] === undefined) continue;
    const value = source[key];
    globals[key] = typeof value === 'function' && /^[a-z]/u.test(key) ? value.bind(window) : value;
  }
  globals.window = window;
  globals.document = window.document;
  globals.self = globalThis;
  globals.requestAnimationFrame = () => 0;
  globals.cancelAnimationFrame = () => undefined;

  // Vue reads the DOM globals when it loads, so it is imported only after they exist.
  const { createApp, defineComponent, h, nextTick, onErrorCaptured, onMounted, shallowRef } =
    await consumer.import<typeof VuePackage>('vue');
  const { TresCanvas, useTresContext: tresContext } = await consumer.import<typeof TresPackage>('@tresjs/core');
  const { Text, TextGroup } = await consumer.import<typeof GlyphVue>('@pmndrs/glyph/vue');

  // A structural stand-in for Tres's renderer contract: no `isRenderer`, so Tres never initializes a GPU.
  function stubRenderer(setup: { readonly canvas: unknown }): never {
    const canvas = ((setup.canvas as { readonly value?: unknown }).value ?? setup.canvas) as {
      width: number;
      height: number;
    };
    return {
      domElement: canvas,
      shadowMap: { enabled: false, type: 0 },
      toneMapping: 0,
      toneMappingExposure: 1,
      outputColorSpace: 'srgb',
      render() {},
      setSize(width: number, height: number) {
        canvas.width = width;
        canvas.height = height;
      },
      setPixelRatio() {},
      setClearColor() {},
      dispose() {},
    } as never;
  }

  return {
    consumer,
    async mount(font: GlyphFont, initial: readonly Label[]): Promise<AdapterScene> {
      const current = shallowRef<readonly Label[]>(initial);
      // Component instances; each exposes its retained Three Text once its font selection has loaded.
      const texts = new Map<number, { readonly instance: RetainedText | undefined }>();
      const refs = new Map<number, (value: unknown) => void>();
      const errors: unknown[] = [];
      let renders = 0;
      let context: ReturnType<typeof tresContext> | undefined;
      const settled = Promise.withResolvers<void>();
      const refFor = (key: number) => {
        let ref = refs.get(key);
        if (ref === undefined) {
          ref = (value) => {
            if (value === null) texts.delete(key);
            else texts.set(key, value as { readonly instance: RetainedText | undefined });
          };
          refs.set(key, ref);
        }
        return ref;
      };
      const LabelText = defineComponent({
        props: { label: { type: Object as () => Label, required: true } },
        setup(props) {
          return () => {
            renders++;
            const label = props.label;
            const space = label.text.indexOf(' ');
            return h(
              Text,
              {
                font,
                textStyle: { fontSize: label.fontSize },
                constraints: { width: { mode: 'exact', size: label.width } },
                ref: refFor(label.key),
              },
              () =>
                label.formatted
                  ? [
                      h(Text, { textStyle: { color: '#ff2f00' } }, () => label.text.slice(0, space)),
                      label.text.slice(space),
                    ]
                  : label.text,
            );
          };
        },
      });
      const Probe = defineComponent({
        setup() {
          // A Vue composable, called in setup; the React hooks lint rule matches only its `use` name.
          context = tresContext();
          onMounted(() => settled.resolve());
          onErrorCaptured((error) => {
            errors.push(error);
            settled.resolve();
            return false;
          });
          return () => h(TextGroup, null, () => current.value.map((label) => h(LabelText, { key: label.key, label })));
        },
      });
      const Root = defineComponent({
        setup() {
          return () =>
            h(
              TresCanvas,
              { renderer: stubRenderer, renderMode: 'on-demand', windowSize: true },
              { default: () => h(Probe) },
            );
        },
      });
      const container = window.document.createElement('div');
      window.document.body.append(container);
      const app = createApp(Root);
      app.config.errorHandler = (error) => {
        errors.push(error);
        settled.resolve();
      };
      const assertNoErrors = () => {
        if (errors.length !== 0) throw errors[0];
      };
      app.mount(container as unknown as Element);
      await settled.promise;
      await nextTick();
      assertNoErrors();
      if (context === undefined) throw new Error('Tres did not provide its context');
      const scene = context.scene.value as unknown as Parameters<typeof publishThreeFrame>[0] &
        Parameters<typeof drawnGlyphs>[0];
      publishThreeFrame(scene);

      const text = (key: number) => {
        const found = texts.get(key)?.instance;
        if (found === undefined) throw new Error(`Vue label ${String(key)} is not mounted`);
        return found;
      };
      return {
        async render(labels) {
          current.value = labels;
          await nextTick();
          assertNoErrors();
          publishThreeFrame(scene);
        },
        measure: (key) => text(key).measure(),
        published: (key) => committedRevision(text(key)),
        get renders() {
          return renders;
        },
        observe: () => {
          let mounted = 0;
          for (const component of texts.values()) if (component.instance !== undefined) mounted++;
          return { texts: mounted, drawnGlyphs: drawnGlyphs(scene) };
        },
        async unmount() {
          app.unmount();
          container.remove();
          await nextTick();
          // Default-root release is deferred one microtask so sibling unmounts coalesce; give it that turn.
          await Promise.resolve();
        },
      };
    },
  };
}
