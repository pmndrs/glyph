import {
  bitmap,
  createFontStack,
  glyph,
  msdf,
  slug,
  span,
  txt,
  type Font,
  type FontFace,
  type GlyphFontError,
  type RasterFormatMetadata,
} from '@pmndrs/glyph';
import { Pixi3DConfig, Pixi3DTextMaterial, type Pixi3DText } from '@pmndrs/glyph/pixi3d';
import {
  GlyphErrorBoundary,
  GlyphProvider,
  Text,
  useBitmap,
  useFont,
  useMsdf,
  useSlug,
  type Pixi3DReactTextProps,
} from '@pmndrs/glyph/pixi3d/react';
import { useRef } from 'react';

const handle = glyph.handle('pixi3d:react-typed', Pixi3DConfig);
const title = glyph.fontFace('/fonts/Inter.font.glb', { format: msdf });
const body = glyph.fontFace('/fonts/Inter.font.glb', { format: slug });
const material = new Pixi3DTextMaterial({});
declare const lit: boolean;

function JsxTypeAssertions() {
  const retained = useRef<Pixi3DText<typeof title>>(null);
  return (
    <GlyphProvider handle={handle}>
      {/* Text options and the holder's Container3D props share one prop bag. */}
      <Text
        font={title}
        ref={retained}
        style={{ fontSize: 0.5, color: '#ffffff' }}
        layout={{ align: 'center' }}
        constraints={{ width: { mode: 'at-most', size: 4 } }}
        material={material}
        pixelSnapping
        position={{ x: 0, y: 1, z: 0 }}
        visible
      >
        Score {12}
      </Text>
      <Text
        font={body}
        ref={(value) => {
          value satisfies Pixi3DText<typeof body> | null;
        }}
      >
        {txt`Plain ${span({ color: '#ff0000' })`red`}`}
      </Text>
      <GlyphProvider handle={handle('hud')}>
        {/* A prop set to `undefined` reads as the prop left out. */}
        <Text font={body} material={lit ? material : undefined} style={undefined} pixelSnapping={undefined}>
          {['Lines ', [1, ' and ', 2]]}
        </Text>
      </GlyphProvider>
      <GlyphProvider handle="hud">
        <Text font={body}>{null}</Text>
      </GlyphProvider>
      {/* @ts-expect-error A text draws one font face. */}
      <Text>Unbound</Text>
      <Text font={body}>
        {/* @ts-expect-error Content is plain or one formatted text; nodes are refused. */}
        <Text font={body}>Nested</Text>
      </Text>
      {/* @ts-expect-error The ref holds a text of the font's format. */}
      <Text font={body} ref={retained} />
    </GlyphProvider>
  );
}

function ErrorBoundaryTypeAssertions() {
  return (
    <>
      <GlyphErrorBoundary
        onError={(error) => {
          error satisfies unknown;
        }}
        fallback={(error, reset) => {
          error satisfies unknown;
          reset satisfies () => void;
          return null;
        }}
      >
        <Text font={body}>Guarded</Text>
      </GlyphErrorBoundary>
      <GlyphErrorBoundary fallback={null} />
      {/* @ts-expect-error A boundary says what it shows in place of the failed subtree. */}
      <GlyphErrorBoundary />
    </>
  );
}

function ProviderTypeAssertions() {
  const named = useRef<Pixi3DText<string>>(null);
  return (
    <>
      {/* Every provider prop is optional; `fontFaces` takes sources, source configs and FontFaces. */}
      <GlyphProvider
        fontFaces={{
          Inter: '/fonts/Inter.font.glb',
          Title: { src: '/fonts/Inter.font.glb', format: msdf },
          Body: body,
        }}
        fallback={null}
        errorFallback={(error, dismiss) => {
          error satisfies GlyphFontError;
          dismiss satisfies () => void;
          return null;
        }}
      >
        {/* A family name draws a face of a format only known when it renders. */}
        <Text font="Inter" ref={named}>
          Named
        </Text>
        {/* @ts-expect-error A named face is not known to be the title's format. */}
        <Text font="Title" ref={retainedTitle()} />
      </GlyphProvider>
      <GlyphProvider errorFallback={null}>
        <Text font={title}>Default handle</Text>
      </GlyphProvider>
      {/* @ts-expect-error A table entry is a source, a source config or a FontFace. */}
      <GlyphProvider fontFaces={{ Inter: 12 }} />
    </>
  );
}

declare function retainedTitle(): React.Ref<Pixi3DText<typeof title>>;

function HookTypeAssertions() {
  const generic = useFont('/fonts/Inter.font.glb');
  generic satisfies Font<RasterFormatMetadata>;
  const typed = useFont('/fonts/Inter.font.glb', { format: msdf });
  typed satisfies Font<typeof msdf>;
  const msdfFace = useMsdf('/fonts/Inter.font.glb');
  msdfFace satisfies Font<typeof msdf>;
  const slugFace = useSlug('/fonts/Inter.font.glb', { cubicSubdivisions: 2 });
  slugFace satisfies Font<typeof slug>;
  const bitmapFace = useBitmap('/fonts/Inter.font.glb', { strikes: [16] });
  bitmapFace satisfies Font<typeof bitmap>;
  // @ts-expect-error A hook returns a Font lease, not a FontFace.
  msdfFace satisfies FontFace;
  const stack = createFontStack(bitmapFace, slugFace);
  // @ts-expect-error A Bitmap load names its strikes.
  useBitmap('/fonts/Inter.font.glb');
  return (
    <>
      {/* A hook's Font is a Text font, and keeps its format in the ref. */}
      <Text font={typed} ref={(value) => void (value satisfies Pixi3DText<typeof typed> | null)}>
        Typed
      </Text>
      <Text font={generic}>Generic</Text>
      <Text font={msdfFace}>MSDF</Text>
      <Text font={slugFace}>Slug</Text>
      <Text font={bitmapFace}>Bitmap</Text>
      {/* A stack's members may differ in format; the ref reads every member's. */}
      <Text font={stack} ref={(value) => void (value satisfies Pixi3DText<typeof stack> | null)}>
        Stacked
      </Text>
    </>
  );
}

// Preloads and clears are module-level calls, outside any component.
useFont.preload('/fonts/Inter.font.glb', { format: bitmap({ strikes: [16] }) }) satisfies Promise<void>;
useMsdf.preload('/fonts/Inter.font.glb') satisfies Promise<void>;
useSlug.clear('/fonts/Inter.font.glb') satisfies void;
useBitmap.clear('/fonts/Inter.font.glb', { strikes: [16] }) satisfies void;
// @ts-expect-error A Bitmap preload names its strikes.
void useBitmap.preload('/fonts/Inter.font.glb');

const properties: Pixi3DReactTextProps<typeof title> = { font: title, children: 'Typed' };
// @ts-expect-error The font and its content are props of the component, set once.
properties.font = title;

void JsxTypeAssertions;
void ErrorBoundaryTypeAssertions;
void ProviderTypeAssertions;
void HookTypeAssertions;
