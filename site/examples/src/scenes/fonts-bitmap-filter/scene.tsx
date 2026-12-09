import { glyph } from '@pmndrs/glyph';
import { GlyphProvider, Text, useBitmap, useMsdf } from '@pmndrs/glyph/react';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { useThree } from '@react-three/fiber/webgpu';
import { use } from 'react';

import { INTER } from '../../fonts';
import { ACCENT, PAPER, PAPER_DIM } from '../../theme';
import { VT323, VT323_STRIKES } from '../fonts-bitmap-strikes/scene';

/**
 * One pixel face drawn three times larger than its strike, twice. `bitmapFilter`
 * is a handle option, so the two rows come from two handles: the default
 * `'linear'` interpolates between texels and the enlarged pixels go soft;
 * `'nearest'` reads the nearest texel and keeps them square. Both rows are
 * pixel-snapped and pick the same strike: `rasterPixelRatio` is a third of the
 * device pixel ratio, so the strike is the one for a third of the size.
 */
export const SCALE = 3;
export const FONT_SIZE = 16 * SCALE;

const handlesReady = glyph.init().then(() => ({
  linear: glyph.handle('examples:fonts-bitmap-filter:linear', defineThreeConfig({ bitmapFilter: 'linear' })),
  nearest: glyph.handle('examples:fonts-bitmap-filter:nearest', defineThreeConfig({ bitmapFilter: 'nearest' })),
}));

export default function FontsBitmapFilter() {
  const handles = use(handlesReady);
  const { width, dpr } = useThree((state) => state.viewport);
  const left = -width / 2 + Math.max(24, width * 0.08);

  return (
    <>
      {(['linear', 'nearest'] as const).map((filter, index) => (
        <GlyphProvider key={filter} handle={handles[filter]}>
          <Row filter={filter} left={left} top={120 - index * 130} dpr={dpr} />
        </GlyphProvider>
      ))}
    </>
  );
}

function Row({
  filter,
  left,
  top,
  dpr,
}: {
  readonly filter: 'linear' | 'nearest';
  readonly left: number;
  readonly top: number;
  readonly dpr: number;
}) {
  const pixel = useBitmap(VT323, VT323_STRIKES);
  const inter = useMsdf(INTER);
  return (
    <>
      <Text
        font={inter}
        style={{ fontSize: 13, color: filter === 'nearest' ? ACCENT : PAPER_DIM, letterSpacing: 0.4 }}
        layout={{ wrap: 'none' }}
        position={[left, top, 0]}
      >
        {`bitmapFilter: '${filter}', strike drawn at ${SCALE}x`}
      </Text>
      <Text
        font={pixel}
        rasterPixelRatio={dpr / SCALE}
        pixelSnapping
        style={{ fontSize: FONT_SIZE, color: PAPER, lineHeight: 1 }}
        layout={{ wrap: 'none' }}
        position={[left, top - 24, 0]}
      >
        PIXEL ART 1987
      </Text>
    </>
  );
}
