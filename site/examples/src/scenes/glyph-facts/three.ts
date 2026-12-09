import { glyph, msdf } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import type { Scene } from 'three/webgpu';

import { INTER } from '../../fonts';
import { pulse, wave } from './scene';

/**
 * The imperative twin: a handle created with `glyphFacts: true`, and the same
 * two materials. Without the option, reading `context.glyphIndex` or
 * `context.glyphOrigin` in a material throws.
 */
export async function mount(scene: Scene): Promise<() => void> {
  await glyph.init();
  const facts = glyph.handle('examples:glyph-facts', defineThreeConfig({ glyphFacts: true }));
  const Inter = glyph.fontFace(INTER, { format: msdf });
  await Inter.load();

  const indexed = facts.createText({
    font: Inter,
    text: 'Every glyph knows its index',
    material: wave,
    style: { fontSize: 0.72, decoration: { underline: true, thickness: 0.05 } },
    layout: { wrap: 'none' },
    constraints: { anchor: { x: 'center', y: 'middle' } },
  });
  indexed.position.set(0, 1.1, 0);

  const placed = facts.createText({
    font: Inter,
    text: 'and where it stands',
    material: pulse,
    style: { fontSize: 0.72 },
    layout: { wrap: 'none' },
    constraints: { anchor: { x: 'center', y: 'middle' } },
  });
  placed.position.set(0, -1.45, 0);

  scene.add(indexed, placed);
  glyph.shape();

  return () => {
    indexed.dispose();
    placed.dispose();
    Inter.dispose();
    facts.dispose();
  };
}
