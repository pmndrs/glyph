import { glyph } from '@pmndrs/glyph';
import { GlyphProvider, Text, useMsdf } from '@pmndrs/glyph/react';
import { defineTextMaterial, defineThreeConfig } from '@pmndrs/glyph/three';
import { use } from 'react';
import { color, float, mix, sin, time, vec3 } from 'three/tsl';

import { INTER } from '../../fonts';
import { ACCENT, PAPER_DIM } from '../../theme';

/**
 * Per-glyph effects from two facts a material reads on a handle created with
 * `glyphFacts: true`, with no `split()`. Top: `glyphIndex` drives a wave and a
 * colour, and the underline, whose decoration context carries the index of the
 * glyphs it runs under, rises with them. Bottom: `glyphOrigin` is each glyph's
 * pen origin, so every glyph pulses about its own baseline point. Both texts
 * are one draw each, laid out once; the GPU does the motion.
 */
export const AMPLITUDE = 0.12;
export const PULSE = 0.35;

/** One expression for glyphs and the line under them: a decoration's index is a float along its rectangle. */
export const wave = defineTextMaterial(
  (context) => {
    const material = context.createDefaultMaterial();
    const index = context.kind === 'decoration' ? context.glyphIndex : float(context.glyphIndex);
    const phase = index.mul(0.55).sub(time.mul(3));
    material.positionNode = context.position.add(vec3(0, sin(phase).mul(AMPLITUDE), 0));
    if (context.kind === 'glyph') {
      material.colorNode = mix(color('#70d6ff'), color(ACCENT), sin(phase).mul(0.5).add(0.5));
    }
    return material;
  },
  { boundsPadding: AMPLITUDE },
);

/** Scales every vertex about its own glyph's origin; the delta is added in paragraph units, so the Text stays unscaled. */
export const pulse = defineTextMaterial(
  (context) => {
    const material = context.createDefaultMaterial();
    if (context.kind !== 'glyph') return material;
    const fromOrigin = context.paragraphPosition.sub(context.glyphOrigin);
    const scale = sin(float(context.glyphIndex).mul(0.9).sub(time.mul(2.4))).mul(PULSE);
    material.positionNode = context.position.add(fromOrigin.mul(scale));
    return material;
  },
  { boundsPadding: 1 },
);

const handleReady = glyph
  .init()
  .then(() => glyph.handle('examples:glyph-facts', defineThreeConfig({ glyphFacts: true })));

export default function GlyphFacts() {
  const facts = use(handleReady);
  const inter = useMsdf(INTER);

  return (
    <GlyphProvider handle={facts}>
      <Caption y={2.2}>context.glyphIndex: a wave the underline follows</Caption>
      <Text
        font={inter}
        material={wave}
        style={{ fontSize: 0.72, letterSpacing: 0.01, decoration: { underline: true, thickness: 0.05 } }}
        layout={{ wrap: 'none', align: 'center' }}
        constraints={{ width: { mode: 'exact', size: 10 }, anchor: { x: 'center', y: 'middle' } }}
        position={[0, 1.1, 0]}
      >
        Every glyph knows its index
      </Text>
      <Caption y={-0.35}>context.glyphOrigin: each glyph scales about its own pen origin</Caption>
      <Text
        font={inter}
        material={pulse}
        style={{ fontSize: 0.72, color: ACCENT }}
        layout={{ wrap: 'none', align: 'center' }}
        constraints={{ width: { mode: 'exact', size: 10 }, anchor: { x: 'center', y: 'middle' } }}
        position={[0, -1.45, 0]}
      >
        and where it stands
      </Text>
    </GlyphProvider>
  );
}

function Caption({ y, children }: { readonly y: number; readonly children: string }) {
  const inter = useMsdf(INTER);
  return (
    <Text
      font={inter}
      style={{ fontSize: 0.22, color: PAPER_DIM, letterSpacing: 0.02 }}
      layout={{ wrap: 'none', align: 'center' }}
      constraints={{ width: { mode: 'exact', size: 10 }, anchor: { x: 'center', y: 'middle' } }}
      position={[0, y, 0]}
    >
      {children}
    </Text>
  );
}
