import { glyph, msdf, slug, span, txt } from '@pmndrs/glyph';
import { Pixi3DConfig, Pixi3DTextMaterial, type Pixi3DText } from '@pmndrs/glyph/pixi3d';
import { GlyphProvider, Text, type Pixi3DReactTextProps } from '@pmndrs/glyph/pixi3d/react';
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

const properties: Pixi3DReactTextProps<typeof title> = { font: title, children: 'Typed' };
// @ts-expect-error The font and its content are props of the component, set once.
properties.font = title;

void JsxTypeAssertions;
