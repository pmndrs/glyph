import {
  Constraints,
  createFontStack,
  glyph,
  ParagraphLayout,
  span,
  TextStyle,
  txt,
  type Font,
  type FontStack,
  type FontFaceTransfer,
  type BorrowedGlyph,
  type GlyphOutlineContour,
  type SerializedFontFace,
} from '../../src/index.js';
import { bitmap } from '../../src/raster/bitmap.js';
import { msdf } from '../../src/raster/msdf.js';
import { slug } from '../../src/raster/slug.js';
import { defineGlyphConfig } from '../../src/config/glyph.js';
import {
  Decorations,
  Glyphs,
  Text,
  TextGroup,
  ThreeConfig,
  ThreeFontFormats,
  defineThreeConfig,
  defineTextMaterial,
  projectTextFlowBounds,
  projectTextFlowSilhouette,
  span as threeSpan,
  type ProjectTextFlowBoundsOptions,
  type ProjectTextFlowSilhouetteOptions,
  type ThreeCodec,
  type ThreeHandle,
} from '../../src/three.js';
import type * as ThreeApi from '../../src/three.js';

declare const bitmapFont: Font<typeof bitmap>;
declare const mtsdfFont: Font<typeof msdf>;
declare const threeGeometry: import('three/webgpu').BufferGeometry;
declare const projectionOptions: ProjectTextFlowBoundsOptions;
declare const silhouetteProjectionOptions: ProjectTextFlowSilhouetteOptions;

projectTextFlowBounds(projectionOptions) satisfies import('../../src/text-properties.js').TextFlowExclusion | undefined;
projectTextFlowSilhouette(silhouetteProjectionOptions) satisfies
  | import('../../src/text-properties.js').TextFlowExclusion
  | undefined;

const emphasis = span(bitmapFont, { color: '#ff00ff' });
const green = span({ color: '#00ff00' });
const warningMaterial = defineTextMaterial((context) => {
  context.root.renderObject satisfies import('three/webgpu').Object3D;
  return context.createDefaultMaterial();
});
// @ts-expect-error Publication boundaries are package-private implementation state.
type _NoThreeRootBinding = ThreeApi.ThreeRootBinding;
// @ts-expect-error The renamed publication boundary also remains package-private.
type _NoThreePublicationBoundary = ThreeApi.ThreePublicationBoundary;
const warning = threeSpan(warningMaterial, { color: '#ffcc00' });
const styles = TextStyle.create({ base: { fontSize: 16 }, accent: { color: '#00ff00' } });
const layouts = ParagraphLayout.create({
  centered: { align: 'center' },
  wrapped: { wrap: 'word' },
  contouredCap: {
    dropCap: {
      lines: 3,
      contour: [
        [0, 0],
        [1, 0],
        [0, 1],
      ],
    },
  },
});
const constraints = Constraints.create({
  card: { width: { mode: 'at-most', size: 320 } },
  naturalHeight: { height: { mode: 'unconstrained' } },
});
const three: ThreeHandle = glyph.handle('three:type-fixture', ThreeConfig);
declare const threeCodec: ThreeCodec;
threeCodec.descriptor satisfies object;
// @ts-expect-error Three renderer resources remain package-owned state.
void threeCodec.resources;
// @ts-expect-error Compiled Three raster programs remain package-owned state.
void threeCodec.programs;
const extendedThreeConfig = defineGlyphConfig({
  ...ThreeConfig,
  fonts: {
    default: 'experimental',
    formats: { ...ThreeFontFormats, experimental: bitmap },
  },
});
glyph.handle('three:extended-type-fixture', extendedThreeConfig) satisfies ThreeHandle;
const hud = three('hud');
hud.createText({ font: bitmapFont, text: 'Named root' });
// @ts-expect-error A failure found while rendering is thrown from renderer.render(); there is no error callback.
void hud.onError;
const hudText = hud.createText({ font: bitmapFont, text: 'Thrown, not reported' });
// @ts-expect-error A Text has no error callback; the thrown message quotes the text that failed.
void hudText.onError;
// @ts-expect-error Nor a failure to read: failures throw, and nothing walks texts to find one.
void hudText.error;
// @ts-expect-error A text that failed is pending until its input changes; there is no failed state.
void ({ status: 'failed', error: undefined } satisfies ReturnType<typeof hudText.commitState>);
hudText.commitState().status satisfies 'unbound' | 'pending' | 'committed';
// @ts-expect-error A TextGroup has no error callback either.
void hud.createTextGroup().onError;
// @ts-expect-error Nor a failure to read.
void hud.createTextGroup().error;
// @ts-expect-error Material mutation has one property surface, not a duplicate setter method.
hud.setMaterial(undefined);
// @ts-expect-error Renderer publication objects stay behind the Three config schema.
void three.renderObject;
// @ts-expect-error Scene discovery is internal to the Three root host.
void hud.scene;
// @ts-expect-error Renderer services are not part of the application-facing root.
void hud.services;
// @ts-expect-error Calling a handle only creates or selects named roots.
three();
// @ts-expect-error A named root is terminal; roots cannot create nested roots.
hud('nested');
// @ts-expect-error Text construction is owned by a Three handle root.
const rootlessText = new Text({ font: bitmapFont, text: 'rootless' });
void rootlessText;
// @ts-expect-error TextGroup construction is owned by a Three handle root.
const rootlessGroup = new TextGroup();
void rootlessGroup;
// @ts-expect-error ThreeRoot construction is owned by a Three handle.
const rootlessThreeRoot = new ThreeRoot(undefined, undefined, () => undefined);
void rootlessThreeRoot;
const inter = glyph.fontFace('/fonts/Inter.font.glb', {
  family: 'Inter',
  format: [slug, bitmap({ strikes: [8, 16] })],
});
const namedByKey = glyph.fontFace('/fonts/Named.font.glb', {
  family: 'Named',
  format: ['slug', 'msdf'],
});
namedByKey.slug.load() satisfies Promise<typeof namedByKey.slug>;
namedByKey.msdf.load() satisfies Promise<typeof namedByKey.msdf>;
// @ts-expect-error Font loading belongs to FontFace, not the renderer handle.
three.loadFont(inter);
// @ts-expect-error Internal Font acquisition does not leak through named roots.
hud.acquireFont(inter.slug);
// @ts-expect-error Bitmap requires its bake contract; use bitmap({ strikes: [...] }).
glyph.fontFace('/fonts/bitmap-without-options.font.glb', { format: bitmap });
// @ts-expect-error A FontFace format declaration must not be empty.
glyph.fontFace('/fonts/no-formats.font.glb', { format: [] });
inter.default satisfies typeof inter;
void inter.bitmap;
// @ts-expect-error Undeclared formats are not present on a typed FontFace.
void inter.msdf;
inter.slug.load() satisfies Promise<typeof inter.slug>;
inter.slug.clone() satisfies Promise<FontFaceTransfer>;
inter.formats() satisfies Promise<readonly string[]>;
// @ts-expect-error Format selections inspect through their owning FontFace declaration.
inter.slug.formats();
const discovered = glyph.fontFace('/fonts/discovered.font.glb');
const loadedDiscovered = await glyph.fontFace('/fonts/loaded.font.glb').load();
loadedDiscovered satisfies import('../../src/index.js').FontFace<never>;
glyph.fontFace(new URL('/fonts/discovered.font.glb', 'https://example.com'));
glyph.fontFace(new Blob(), { family: 'BlobFont' });
glyph.fontFace(new File([], 'Inter.font.glb'));
// @ts-expect-error Omitted format declarations do not synthesize technique members.
void discovered.slug;
// @ts-expect-error FontFace accepts the canonical source directly, not the legacy loader request object.
glyph.fontFace({ baked: '/fonts/legacy.font.glb' });
// @ts-expect-error FontFace does not accept unowned byte views; wrap bytes in a Blob or SerializedFontFace.
glyph.fontFace(new Uint8Array());
// @ts-expect-error Request transport state is not a reusable FontFace source identity.
glyph.fontFace(new Request('/fonts/Inter.font.glb'));
// @ts-expect-error Raw buffers have no ownership contract; wrap bytes in a Blob or SerializedFontFace.
glyph.fontFace(new ArrayBuffer(0));
// @ts-expect-error FontFace config accepts only family and format.
glyph.fontFace('/fonts/Inter.font.glb', { src: '/fonts/Other.font.glb' });
declare const transferred: SerializedFontFace;
glyph.fontFace(transferred) satisfies import('../../src/index.js').FontFace<never>;
three.createText({ font: inter.slug, text: 'Loaded before construction' }) satisfies import('../../src/three.js').Text<
  typeof slug
>;
three.createText({ font: 'Inter', text: 'Root family lookup' });
// Issue 15: plain Three builds a fallback stack from FontFace selections, typed like a stack of their Fonts.
const latinFace = glyph.fontFace('/fonts/Inter.font.glb', { format: msdf });
const iconFace = glyph.fontFace('/fonts/Icons.font.glb', { format: slug });
const faceStack = createFontStack(latinFace, iconFace);
faceStack satisfies FontStack<typeof msdf | typeof slug, typeof latinFace | typeof iconFace>;
const faceStackText = three.createText({ font: faceStack, text: 'Hello' });
faceStackText satisfies import('../../src/three.js').Text<typeof msdf | typeof slug>;
// @ts-expect-error The stack's raster union is exact: a Bitmap text is not one of its formats.
faceStackText satisfies import('../../src/three.js').Text<typeof bitmap>;
// text.font returns the font as given: here the stack of faces, never the Fonts the text leased for them.
faceStackText.font satisfies import('../../src/three.js').TextFont<typeof msdf | typeof slug>;
// What text.font reads back creates another text of the same formats.
three.createText({ font: faceStackText.font, text: 'Shares the stack' }) satisfies import('../../src/three.js').Text<
  typeof msdf | typeof slug
>;
// A text of several declared formats is assignable to the handle-wide Text type applications annotate.
faceStackText satisfies import('../../src/three.js').Text<import('../../src/index.js').RasterFormatMetadata>;
// A span may name any one of the stack's formats.
three.createText({
  font: faceStack,
  text: txt`Hello ${span(iconFace)`icon`}`,
}) satisfies import('../../src/three.js').Text<typeof msdf | typeof slug>;
three.createText({ font: faceStack, text: txt`Hello ${span(latinFace)`latin`}` });
// @ts-expect-error A face stack is not a stack of Fonts, so the read-back has no Font members to dispose.
faceStackText.font satisfies import('../../src/index.js').FontSelection<typeof msdf | typeof slug>;
// A text from a face with no declared format stays assignable to the handle-wide Text type applications annotate.
three.createText({
  font: glyph.fontFace('/fonts/Undeclared.font.glb'),
  text: 'Hello',
}) satisfies import('../../src/three.js').Text<import('../../src/index.js').RasterFormatMetadata>;
faceStackText.font = createFontStack(iconFace, latinFace);
faceStackText.set({ font: latinFace });
const mixedStack = createFontStack(latinFace, bitmapFont);
mixedStack satisfies FontStack<typeof msdf | typeof bitmap, typeof latinFace | typeof bitmapFont>;
three.createText({ font: mixedStack, text: 'A face and a Font' }) satisfies import('../../src/three.js').Text<
  typeof msdf | typeof bitmap
>;
// Font-only stacks keep their exact member type.
createFontStack(bitmapFont, mtsdfFont) satisfies FontStack<
  typeof bitmap | typeof msdf,
  Font<typeof bitmap | typeof msdf>
>;
createFontStack(bitmapFont) satisfies FontStack<typeof bitmap, typeof bitmapFont>;
const iconSpan = span(iconFace, { color: '#ffcc00' });
three.createText({ font: iconFace, text: txt`Icons ${iconSpan`here`}` }) satisfies import('../../src/three.js').Text<
  typeof slug
>;
three.createText({ font: faceStack, text: txt`Hello ${span(faceStack)`there`}` });
threeSpan(latinFace, warningMaterial);
// @ts-expect-error A stack member is a Font or a FontFace selection.
createFontStack(latinFace, '/fonts/Inter.font.glb');
// @ts-expect-error A span names a Font, a FontFace selection, or a stack of them.
void span({ family: 'Forged', format: msdf });
const label = three.createText({
  font: bitmapFont,
  pixelSnapping: true,
  text: txt`Typed ${emphasis`span`}`,
  style: [styles.base, false, null, styles.accent],
  layout: [layouts.centered, layouts.wrapped],
});
// @ts-expect-error Box3 compatibility does not expose mutable renderer geometry.
label.geometry satisfies import('three/webgpu').BufferGeometry;
// @ts-expect-error Box3 compatibility does not expose mutable renderer geometry.
label.geometry = threeGeometry;
const labels = three.createTextGroup({ batching: 'auto', pixelSnapping: true });
labels.batching = 'group';
labels.batching = 'shared';
// @ts-expect-error TextGroup batching is a closed policy union.
labels.batching = 'isolated';
label.set({ material: undefined, flow: undefined, style: undefined, layout: undefined, constraints: undefined });
// @ts-expect-error Three paint order is the scene graph and renderOrder; core paragraph order is not a Text property.
label.set({ order: 1 });
// @ts-expect-error A Three Text is constructed without a core paragraph order.
three.createText({ font: bitmapFont, text: 'Ordered by the scene', order: 1 });
// @ts-expect-error TextGroup material mutation has one property surface, not a duplicate setter method.
labels.setMaterial(undefined);
const capacityThree = glyph.handle(
  'three:capacity-type-fixture',
  defineThreeConfig({ capacity: { size: 4_096, policy: 'chunk' } }),
);
capacityThree.createText({ font: bitmapFont, text: 'Config-owned root policy' });
// Bitmap page filtering is one handle-wide sampler choice, with the same two values in every renderer.
defineThreeConfig({ bitmapFilter: 'nearest' });
// @ts-expect-error Only 'linear' and 'nearest' are page filters.
defineThreeConfig({ bitmapFilter: 'point' });
defineThreeConfig({ msdfMinification: true });
// @ts-expect-error the option is a boolean
defineThreeConfig({ msdfMinification: 'on' });
// @ts-expect-error Capacity is immutable config policy, not mutable root state.
three.setCapacity({ size: 4_096, policy: 'chunk' });
// @ts-expect-error Compositing is immutable config policy, not mutable root state.
three.setCompositing('independent');
three.createText({ font: bitmapFont, text: txt`Warning: ${warning`100`}` });
labels.add(label);
glyph.shape();
label.text = 'Updated';
label.text = 'Updated!';
label.text = txt`${green`Updated`}`;
label.constraints = [constraints.card, constraints.naturalHeight];
const measurement = label.measure();
void measurement.contentWidth;
const borrowedGlyphId: number = label.readGlyphs((layout) => {
  layout satisfies ThreeApi.BorrowedGlyphLayout;
  layout.glyphAt(0) satisfies BorrowedGlyph;
  return layout.glyphAt(0).glyphId;
});
void borrowedGlyphId;

labels.add(three.createText({ font: mtsdfFont, text: 'Mixed technique' }));

const [detachedGlyphs, detachedDecorations] = label.split();
detachedGlyphs satisfies Glyphs;
detachedDecorations satisfies Decorations | undefined;
detachedGlyphs.outlineAt(0) satisfies GlyphOutlineContour[];
// @ts-expect-error Renderer record state is private.
void detachedGlyphs.glyphAt(0).drawn;
detachedGlyphs.glyphAt(0).fontHandle satisfies number;
detachedGlyphs.glyphAt(0).glyphId satisfies number;
// @ts-expect-error The font id is a plain number, not a branded FontHandle.
detachedGlyphs.glyphAt(0).fontHandle satisfies import('../../src/identity.js').FontHandle;
// @ts-expect-error Detached source-layout mapping stays private.
void detachedGlyphs.glyphAt(0).sourceIndex;
void detachedGlyphs;
void detachedDecorations;
// @ts-expect-error Detached glyph branches are created only by Text.split().
const invalidGlyphs = new Glyphs();
void invalidGlyphs;
// @ts-expect-error No source-condition-only factory may leak through the public class.
Glyphs.create({});
// @ts-expect-error Detached decoration branches are created only by Text.split().
const invalidDecorations = new Decorations();
void invalidDecorations;
// @ts-expect-error No source-condition-only factory may leak through the public class.
Decorations.create({});

TextStyle.create({
  // @ts-expect-error Paragraph flow belongs to ParagraphLayout.create.
  invalid: { align: 'center' },
});
ParagraphLayout.create({
  // @ts-expect-error Text presentation belongs to TextStyle.create.
  invalid: { color: '#ffffff' },
});
Constraints.create({
  // @ts-expect-error Paragraph flow belongs to ParagraphLayout.create.
  invalid: { align: 'center' },
});

void labels;
