import type { Font } from '@pmndrs/glyph';
import { Text, useFont } from '@pmndrs/glyph/react';
import { msdf } from '@pmndrs/glyph';
import type { Text as ThreeText } from '@pmndrs/glyph/three';

function HookTypeAssertions() {
  const selected = useFont('/fonts/Inter.font.glb', { format: msdf });
  selected satisfies Font<typeof msdf>;

  return (
    <Text
      font={selected}
      ref={(value) => {
        value satisfies ThreeText<typeof msdf> | null;
      }}
    >
      Typed JSX
    </Text>
  );
}

void HookTypeAssertions;
