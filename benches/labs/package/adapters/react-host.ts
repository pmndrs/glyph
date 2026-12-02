import type * as ReactPackage from 'react';
import type * as TestRendererPackage from '@react-three/test-renderer';
import type * as GlyphReact from '@pmndrs/glyph/react';
import type { TextGroup as ThreeTextGroup } from '@pmndrs/glyph/three';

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

/**
 * React Three Fiber through `@react-three/test-renderer`, the harness the package's React lifecycle tests use. Its
 * reconciler is Fiber's; its renderer is a mock, so the frame loop stays off (`frameloop: 'never'`) and each commit is
 * published by one explicit Three frame on the canvas scene, as the shared Three fixture publishes its scenes.
 */
export async function loadReactAdapter(line: 'pinned' | 'fiber-v9'): Promise<Adapter> {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { self?: unknown }).self ??= globalThis;
  // No timer-backed frames: an unanswered request leaves the test renderer's loop idle.
  globalThis.requestAnimationFrame ??= () => 0;
  globalThis.cancelAnimationFrame ??= () => undefined;

  const consumer = await openConsumer(line);
  const { createElement, memo } = await consumer.import<typeof ReactPackage>('react');
  const { create } = await consumer.import<typeof TestRendererPackage>('@react-three/test-renderer');
  const { Text, TextGroup } = await consumer.import<typeof GlyphReact>('@pmndrs/glyph/react');

  return {
    consumer,
    async mount(font: GlyphFont, initial: readonly Label[]): Promise<AdapterScene> {
      const texts = new Map<number, RetainedText>();
      const refs = new Map<number, (value: RetainedText | null) => void>();
      let group: ThreeTextGroup | undefined;
      let renders = 0;
      // Stable callback refs: a fresh callback each render would detach and reattach every Text.
      const refFor = (key: number) => {
        let ref = refs.get(key);
        if (ref === undefined) {
          ref = (value) => {
            if (value === null) texts.delete(key);
            else texts.set(key, value);
          };
          refs.set(key, ref);
        }
        return ref;
      };
      const groupRef = (value: ThreeTextGroup | null) => {
        group = value ?? undefined;
      };
      // Memoized like Vue's components: a commit renders only the labels whose desired object changed.
      const LabelText = memo(({ label }: { readonly label: Label }) => {
        renders++;
        const space = label.text.indexOf(' ');
        const children = label.formatted
          ? [
              createElement(Text, { key: 'first', style: { color: '#ff2f00' } }, label.text.slice(0, space)),
              label.text.slice(space),
            ]
          : label.text;
        return createElement(
          Text,
          {
            font,
            style: { fontSize: label.fontSize },
            constraints: { width: { mode: 'exact', size: label.width } },
            ref: refFor(label.key),
          },
          children,
        );
      });
      const tree = (labels: readonly Label[]) =>
        createElement(
          TextGroup,
          { ref: groupRef },
          labels.map((label) => createElement(LabelText, { key: label.key, label })),
        );

      const renderer = await create(tree(initial), { frameloop: 'never' });
      if (group === undefined) throw new Error('React did not attach the TextGroup in its first commit');
      let scene: { parent: unknown } & Parameters<typeof publishThreeFrame>[0] & Parameters<typeof drawnGlyphs>[0] =
        group as never;
      while (scene.parent !== null) scene = scene.parent as typeof scene;
      publishThreeFrame(scene);

      const text = (key: number) => {
        const found = texts.get(key);
        if (found === undefined) throw new Error(`React label ${String(key)} is not mounted`);
        return found;
      };
      return {
        async render(labels) {
          await renderer.update(tree(labels));
          publishThreeFrame(scene);
        },
        measure: (key) => text(key).measure(),
        published: (key) => committedRevision(text(key)),
        get renders() {
          return renders;
        },
        observe: () => ({ texts: texts.size, drawnGlyphs: drawnGlyphs(scene) }),
        async unmount() {
          await renderer.unmount();
        },
      };
    },
  };
}
