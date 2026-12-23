import {
  glyph,
  type GlyphConfigHandle,
  type GlyphDrawInput,
  type GlyphHandle,
  type GlyphOwned,
  type GlyphRoot,
  type PortableResource,
} from '@pmndrs/glyph';
import { defineGlyphConfig } from '@pmndrs/glyph/core';
import * as GlyphConfigApi from '@pmndrs/glyph/core';

// @ts-expect-error Handle construction is package-owned, not part of the public GlyphConfig DSL.
void GlyphConfigApi.createConfiguredGlyphHandle;
// @ts-expect-error What a root holds is package-owned; a config sees it through its device parts.
type _DeviceRootIsPrivate = GlyphConfigApi.DeviceRoot<never, never, never, never, never, never>;
// @ts-expect-error The display list of the renderers that have no device parts yet is not public.
type _DisplayListIsPrivate = GlyphConfigApi.CommandBufferView<never>;

type IsAny<Value> = 0 extends 1 & Value ? true : false;

interface RecordingHost {
  readonly kind: 'recording-host';
  drawn: readonly RecordingDraw[];
}

interface RecordingMaterial {
  readonly color: string;
}

interface RecordingTransform {
  readonly matrix: Float32Array;
}

interface RecordingResource extends GlyphOwned {
  readonly payload: PortableResource;
}

interface RecordingBuffer extends GlyphOwned {
  readonly bytes: Uint8Array;
}

interface RecordingDraw extends GlyphOwned {
  readonly resource: RecordingResource | undefined;
  readonly material: RecordingMaterial | undefined;
}

interface RecordingRoot extends GlyphRoot {
  readonly kind: 'recording-root';
  readonly publications: number;
}

const recordingConfig = defineGlyphConfig({
  encode: () => ({ descriptor: { capabilitySets: [], programs: [] }, codecLabel: 'recording' as const }),
  device: {
    resource: (host: RecordingHost, { payload }): RecordingResource => {
      host.kind satisfies 'recording-host';
      return { payload, dispose: () => undefined };
    },
    buffer: (_host: RecordingHost, { byteLength }): RecordingBuffer => ({
      bytes: new Uint8Array(byteLength),
      dispose: () => undefined,
    }),
    write: (_host: RecordingHost, buffer, byteOffset, bytes) => buffer.bytes.set(bytes, byteOffset),
    draw: (
      _host: RecordingHost,
      { resource, material }: GlyphDrawInput<RecordingResource, RecordingBuffer, RecordingMaterial, RecordingTransform>,
    ): RecordingDraw => ({
      resource,
      material,
      dispose: () => undefined,
    }),
    order: (host: RecordingHost, draws) => {
      host.drawn = draws;
    },
    transform: (_host: RecordingHost, transform: RecordingTransform, index) => {
      index satisfies number | undefined;
      transform.matrix satisfies Float32Array;
    },
  },
  root: {
    create: (context) => {
      context.codec.codecLabel satisfies 'recording';
      context.services.createText satisfies (typeof context.services)['createText'];
      // @ts-expect-error Paragraph order is staged per controller and resolved atomically by Rust.
      void context.services.reorderTexts;
      let publications = 0;
      const extension = {
        kind: 'recording-root' as const,
        get publications() {
          return publications;
        },
      };
      return context.create(extension, {
        boundary: { kind: 'recording-host', drawn: [] },
        shape: {
          accepted: () => {
            publications += 1;
          },
        },
      });
    },
  },
});

type RecordingHandle = GlyphConfigHandle<typeof recordingConfig>;
type RecordingDevice = (typeof recordingConfig)['device'];
type DrawnBuffer = ReturnType<RecordingDevice['buffer']>;
const wrappedRecordingConfig = defineGlyphConfig({ ...recordingConfig });
type WrappedRecordingHandle = GlyphConfigHandle<typeof wrappedRecordingConfig>;

const configIsNotAny: IsAny<typeof recordingConfig> = false;
const bufferIsNotAny: IsAny<DrawnBuffer> = false;
const handleIsNotAny: IsAny<RecordingHandle> = false;
const wrappedHandleIsNotAny: IsAny<WrappedRecordingHandle> = false;
void [configIsNotAny, bufferIsNotAny, handleIsNotAny, wrappedHandleIsNotAny];

const { device } = recordingConfig;

// One part, which calls the part it replaces.
const countingConfig = defineGlyphConfig({
  ...recordingConfig,
  device: {
    ...device,
    write: (host, buffer, byteOffset, bytes) => {
      buffer.bytes satisfies Uint8Array;
      device.write(host, buffer, byteOffset, bytes);
    },
  },
});
countingConfig satisfies typeof recordingConfig;

// A part that makes a richer value, which the other overridden parts receive.
const labelledConfig = defineGlyphConfig({
  ...recordingConfig,
  device: {
    ...device,
    buffer: (host, input) => ({ ...device.buffer(host, input), label: input.scalarType }),
    draw: (host, input) => {
      for (const buffer of input.buffers.lanes.values()) buffer.label satisfies string;
      return { ...device.draw(host, input), rows: input.count };
    },
    order: (host, draws) => {
      for (const draw of draws) draw.rows satisfies number;
      device.order(host, draws);
    },
  },
});
labelledConfig satisfies { readonly root: (typeof recordingConfig)['root'] };

defineGlyphConfig({
  ...recordingConfig,
  // @ts-expect-error The parts that are kept need the buffer that theirs made.
  device: { ...device, buffer: () => ({ other: 1, dispose: () => undefined }) },
});

async function configureGlyph(): Promise<void> {
  await glyph.init();
  await glyph.init();
  const first: RecordingHandle = glyph.handle('recording:first', recordingConfig);
  const second: RecordingHandle = glyph.handle('recording:second', recordingConfig);
  const wrapped: RecordingHandle = glyph.handle('recording:wrapped', wrappedRecordingConfig);
  const structural: RecordingHandle = glyph.handle('recording:structural', { ...recordingConfig });
  first.name satisfies undefined;
  first.disposed satisfies boolean;
  first.kind satisfies 'recording-root';
  first.publications satisfies number;
  first.handle satisfies GlyphHandle<RecordingRoot>;
  const hud = first('hud');
  hud.kind satisfies 'recording-root';
  hud.name satisfies string;
  hud.handle satisfies RecordingHandle;
  // @ts-expect-error The handle fronts its anonymous root; invocation only selects named roots.
  first();
  second.dispose();
  wrapped.dispose();
  structural.dispose();

  // @ts-expect-error The config's exact root result is preserved.
  const wrong: { readonly kind: 'other' } = first;
  void wrong;
}

void configureGlyph;
