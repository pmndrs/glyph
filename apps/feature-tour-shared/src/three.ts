// What the React Three Fiber tour and the TresJS tour share that needs Three: how the page is composited, and the
// material of the per-glyph panel. The package index imports no renderer; only those two tours import this file.
import { defineTextMaterial, type ThreeTextMaterial } from '@pmndrs/glyph/three';
import { color, float, mix, output, sin, sRGBTransferOETF, uniform, vec3, vec4 } from 'three/tsl';
import { Color, LinearSRGBColorSpace, NoToneMapping, type Node, type NodeMaterial } from 'three/webgpu';

import { WAVE } from './content';

/**
 * The tour's page is display-referred, like a 2D canvas: 40% ink over a panel is the 40% mix of the two colours as
 * written. A Three renderer with its default sRGB output blends in linear light and encodes afterwards, which makes
 * translucent light text on a dark ground brighter than that mix. With these two renderer properties nothing is
 * transformed after blending, so what a material writes is what the canvas shows: every material of the page writes
 * display values, through {@link displayColor} for flat fills and {@link pageTextMaterial} for text.
 */
export const PAGE_OUTPUT = { outputColorSpace: LinearSRGBColorSpace, toneMapping: NoToneMapping } as const;

/** `#rrggbb` as the colour a fill or the clear writes unchanged under {@link PAGE_OUTPUT}. */
export function displayColor(hex: string): Color {
  return new Color().setStyle(hex, LinearSRGBColorSpace);
}

/** Encodes what a material computed in linear light for display, before it is blended. */
function displayReferred(material: NodeMaterial): NodeMaterial {
  // `sRGBTransferOETF` is declared without its result's type: it returns the three channels it is given.
  const encoded = sRGBTransferOETF(output.rgb) as Node<'vec3'>;
  material.outputNode = vec4(encoded, output.a);
  return material;
}

/** The text material of a page under {@link PAGE_OUTPUT}: Glyph's default for each format, encoded for display. */
export const pageTextMaterial: ThreeTextMaterial = defineTextMaterial((context) =>
  displayReferred(context.createDefaultMaterial()),
);

/**
 * The material of `glyphInfo/wave` and the uniform its time is written to. `glyphIndex` is the same for the four
 * vertices of a glyph, so every glyph rides the wave whole and takes one colour. Its handle needs `glyphInfo: true`.
 */
export function createWaveMaterial(): { readonly material: ThreeTextMaterial; readonly seconds: { value: number } } {
  const seconds = uniform(0);
  const material = defineTextMaterial(
    (context) => {
      const created = displayReferred(context.createDefaultMaterial());
      if (context.kind !== 'glyph') return created;
      const turn = float(context.glyphIndex).mul(WAVE.phase);
      // `position` has +Y up, so a lift down the page is subtracted.
      const lift = sin(seconds.mul(WAVE.speed).add(turn)).mul(WAVE.amplitude);
      created.positionNode = context.position.sub(vec3(0, lift, 0));
      created.colorNode = mix(color(WAVE.from), color(WAVE.to), sin(turn.add(seconds)).mul(0.5).add(0.5));
      return created;
    },
    { boundsPadding: WAVE.amplitude },
  );
  return { material, seconds };
}
