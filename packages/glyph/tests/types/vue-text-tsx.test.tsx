/* @jsxImportSource vue */
import { bitmap, msdf, type Font } from '@pmndrs/glyph';
import { Text, TextGroup, useFont } from '@pmndrs/glyph/vue';
import { useBitmap } from '@pmndrs/glyph/vue/bitmap';
import type { Text as ThreeText } from '@pmndrs/glyph/three';

declare const bitmapFont: Font<typeof bitmap>;

function TsxTypeAssertions() {
  const selected = useFont('/fonts/Inter.font.glb', { format: msdf });
  const loaded = selected.font.value;
  useBitmap('/fonts/Inter.font.glb', { strikes: [16] }).font.value satisfies Font<typeof bitmap> | undefined;
  return (
    <TextGroup renderOrder={1}>
      <Text font={bitmapFont} textStyle={{ fontSize: 16 }} position={[0, 0, 0]}>
        Typed <Text textStyle={{ color: 'red' }}>TSX</Text>
      </Text>
      {loaded === undefined ? null : (
        <Text
          font={loaded}
          ref={(value: unknown) => {
            void value;
          }}
        >
          Loaded
        </Text>
      )}
    </TextGroup>
  );
}

function RejectedProps() {
  return (
    <TextGroup>
      {/* @ts-expect-error a number selects no font */}
      <Text font={42}>Wrong font</Text>
      {/* @ts-expect-error an object that is no font, stack, or face selects no font */}
      <Text font={{ nope: true }}>Wrong font</Text>
      {/* @ts-expect-error textStyle is a property list */}
      <Text textStyle={42}>Wrong style</Text>
      {/* @ts-expect-error fontSize is a number */}
      <Text textStyle={{ fontSize: 'large' }}>Wrong size</Text>
      {/* @ts-expect-error constraints is a property list */}
      <Text constraints="wide">Wrong constraints</Text>
      {/* @ts-expect-error pixelSnapping is a boolean */}
      <Text pixelSnapping="yes">Wrong snapping</Text>
      <Text font="Inter" position={[0, 0, 0]} renderOrder={2}>
        A family name and pass-through Object3D props stay accepted
      </Text>
    </TextGroup>
  );
}

declare const typedInstance: InstanceType<typeof Text<Font<typeof msdf>>>;
typedInstance.instance satisfies ThreeText<typeof msdf> | undefined;

void TsxTypeAssertions;
void RejectedProps;
