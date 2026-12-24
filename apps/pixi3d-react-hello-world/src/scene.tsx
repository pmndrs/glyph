import { type Container3D, DirectionalLight, Material3D, Mesh3D, TorusKnotGeometry, View3D } from '@pixi/3d';
import { extend, useTick } from '@pixi/react';
import { bitmap, msdf, slug } from '@pmndrs/glyph';
import { GlyphErrorBoundary, GlyphProvider, Text } from '@pmndrs/glyph/pixi3d/react';
import { useEffect, useRef } from 'react';

import fontUrl from '../assets/inter-latin.font.glb?url';
import { publishText, publishView } from './inspect.ts';

// `@pixi/react` builds only the classes it is given: this makes `<pixiView3D>` and the rest available. Glyph's `Text`
// brings its own.
extend({ DirectionalLight, Mesh3D, View3D });

/** One name per raster format. The provider declares, loads and disposes the faces; keep the table's sources fixed. */
const fontFaces = {
  bitmap: { src: fontUrl, format: bitmap({ strikes: [32] }) },
  msdf: { src: fontUrl, format: msdf },
  slug: { src: fontUrl, format: slug },
};
export type Raster = keyof typeof fontFaces;

export interface Greeting {
  readonly message: string;
  readonly size: number;
  readonly color: string;
  readonly raster: Raster;
}

const environment = { skyColor: 0xbfc8ff, groundColor: 0x2a2440, intensity: 0.8 };
const knotGeometry = new TorusKnotGeometry({ radius: 1.1, tube: 0.32 });
const knotMaterial = new Material3D({ baseColor: 0x6574d4, roughness: 0.35, metallic: 0.1 });
const aimAtOrigin = (light: Container3D | null): void => light?.lookAt({ x: 0, y: 0, z: 0 });

/** What stopped the scene, and how to try again. */
export interface Failure {
  readonly message: string;
  readonly retry: () => void;
}
interface SceneProps {
  readonly greeting: Greeting;
  /** Receives a failure while it stands, and `undefined` once a retry clears it. Keep it stable. */
  readonly onFailure: (failure: Failure | undefined) => void;
}

/** A failed `glyph.init()` or font load lands in the boundary, which retries both: the provider is inside it. */
export function Scene({ greeting, onFailure }: SceneProps) {
  return (
    <GlyphErrorBoundary
      fallback={(error, reset) => <FailureReport error={error} reset={reset} onFailure={onFailure} />}
    >
      <TextScene {...greeting} />
    </GlyphErrorBoundary>
  );
}

/** Stands in for the failed scene and hands the failure to the page, whose DOM a fallback in the canvas cannot render. */
function FailureReport({
  error,
  reset,
  onFailure,
}: Pick<SceneProps, 'onFailure'> & { readonly error: unknown; readonly reset: () => void }) {
  useEffect(() => {
    onFailure({ message: error instanceof Error ? error.message : String(error), retry: reset });
    return () => onFailure(undefined);
  }, [error, onFailure, reset]);
  return null;
}

function TextScene({ message, size, color, raster }: Greeting) {
  const view = useRef<View3D>(null);
  const knot = useRef<Mesh3D>(null);
  const seconds = useRef(0);

  // The camera sways around the text and the knot turns behind it. Glyph needs no per-frame call.
  useTick((ticker) => {
    seconds.current += ticker.deltaMS / 1000;
    const time = seconds.current;
    const camera = view.current?.camera;
    camera?.position.set(Math.sin(time * 0.5) * 1.6, 0.6 + Math.sin(time * 0.35) * 0.5, 5);
    camera?.lookAt({ x: 0, y: 0, z: 0 });
    knot.current?.rotation.set(time * 0.2, time * 0.3, 0);
  });

  const holdView = (next: View3D | null): void => {
    view.current = next;
    publishView(next);
  };

  return (
    // The text is lit and sits at the origin, so the view needs a light and a camera that stands back from it.
    <pixiView3D
      ref={holdView}
      autoResize
      toneMapping="aces"
      environment={environment}
      camera={{ position: { x: 0, y: 0.6, z: 5 } }}
    >
      <pixiDirectionalLight ref={aimAtOrigin} color={0xfff2dc} intensity={3} position={{ x: 2, y: 3, z: 4 }} />
      <pixiMesh3D ref={knot} geometry={knotGeometry} material={knotMaterial} position={{ x: 0, y: 0, z: -2.6 }} />
      <GlyphProvider fontFaces={fontFaces}>
        <Text
          ref={publishText}
          label={raster}
          font={raster}
          style={{ fontSize: size, color }}
          layout={{ align: 'center' }}
          constraints={{ anchor: { x: 'center', y: 'middle' }, width: { mode: 'at-most', size: 6 } }}
        >
          {message}
        </Text>
      </GlyphProvider>
    </pixiView3D>
  );
}
