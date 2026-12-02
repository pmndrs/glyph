import type * as CorePackage from '@pmndrs/glyph/core';
import type * as TypeGpuPackage from '@pmndrs/glyph/typegpu';

import { createRecordingTypeGpuHandle, type RecordingStats } from '../typegpu-recording-host.ts';
import { openConsumer, type GlyphFont } from './consumer.ts';
import type { Adapter, AdapterScene, Label } from './scene.ts';

/**
 * TypeGPU through `@pmndrs/glyph/typegpu` on the recording stub root the `publication` suite uses: no WebGPU device,
 * because Labs runs in Node. TypeGPU has no component layer, so the application's own update loop is modelled
 * directly: a changed label receives one `update()` with only the fields that changed, then one shape-and-draw frame.
 */
export async function loadTypeGpuAdapter(): Promise<Adapter<TypeGpuScene>> {
  const consumer = await openConsumer('pinned');
  const { defineTypeGpuConfig } = await consumer.import<typeof TypeGpuPackage>('@pmndrs/glyph/typegpu');
  const { resourceLease } = await consumer.import<typeof CorePackage>('@pmndrs/glyph/core');

  return {
    consumer,
    async mount(font: GlyphFont, initial: readonly Label[]): Promise<TypeGpuScene> {
      const recording = createRecordingTypeGpuHandle({ glyph: consumer.glyph, defineTypeGpuConfig, resourceLease });
      const { handle, stats } = recording;
      type TypeGpuText = ReturnType<typeof handle.createText>;
      const texts = new Map<number, { label: Label; readonly text: TypeGpuText }>();
      let renders = 0;
      const create = (label: Label) =>
        handle.createText({
          font,
          text: label.text,
          style: { fontSize: label.fontSize },
          constraints: { width: { mode: 'exact', size: label.width } },
          position: [0, label.y ?? 0],
        });

      const apply = (labels: readonly Label[]) => {
        const keys = new Set<number>();
        for (const label of labels) {
          keys.add(label.key);
          const mounted = texts.get(label.key);
          if (mounted === undefined) {
            texts.set(label.key, { label, text: create(label) });
            continue;
          }
          const previous = mounted.label;
          if (previous === label) continue;
          mounted.label = label;
          const update: Parameters<TypeGpuText['update']>[0] = {
            ...(label.text === previous.text ? {} : { text: label.text }),
            ...(label.fontSize === previous.fontSize ? {} : { style: { fontSize: label.fontSize } }),
            ...(label.width === previous.width ? {} : { constraints: { width: { mode: 'exact', size: label.width } } }),
            ...(label.y === previous.y ? {} : { position: [0, label.y ?? 0] as const }),
          };
          if (Object.keys(update).length === 0) continue;
          mounted.text.update(update);
          renders++;
        }
        for (const [key, mounted] of texts) {
          if (keys.has(key)) continue;
          mounted.text.dispose();
          texts.delete(key);
        }
        recording.frame();
      };
      apply(initial);

      const text = (key: number) => {
        const found = texts.get(key)?.text;
        if (found === undefined) throw new Error(`TypeGPU label ${String(key)} is not mounted`);
        return found;
      };
      return {
        stats,
        async render(labels) {
          apply(labels);
        },
        measure: (key) => text(key).measure(),
        published: () => stats.publications,
        get renders() {
          return renders;
        },
        observe: () => ({ texts: texts.size, drawnGlyphs: undefined }),
        async unmount() {
          handle.dispose();
        },
      };
    },
  };
}

/** A mounted TypeGPU scene with the recording root's counters, which the position-only workload checks. */
export interface TypeGpuScene extends AdapterScene {
  readonly stats: RecordingStats;
}
