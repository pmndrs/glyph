import type { GlyphHandleFonts } from './glyph.js';
import type { RasterFormatMetadata } from './raster-format.js';
import type { Font } from '../font.js';
import { assertFontFaceLive, isFontFaceSelection, type FontFaceSelection } from '../font-face.js';
import type { ParagraphSpan, TextInput } from '../formatted-text.js';
import { validatingInput } from '../glyph-error.js';
import {
  createFontStack,
  immutableFontVariantIdentity,
  isFontFaceStack,
  isImmutableFont,
  type FontFaceSelectionInput,
  type FontSelection,
  type FontSelectionInputRaster,
  type FontStack,
} from '../loaded-font.js';

/** Formatted text whose span fonts are all Fonts or stacks of Fonts, as the engine binds them. */
export type FontFaceResolvedText<Format extends RasterFormatMetadata> =
  | string
  | Readonly<{
      text: string;
      spans: readonly (Omit<ParagraphSpan<Format>, 'font'> & Readonly<{ font?: FontSelection<Format> }>)[];
    }>;

interface FontFaceLease {
  /** The Font, or the stack of Fonts, a text binds in place of the FontFace input. */
  readonly selection: FontSelection<RasterFormatMetadata>;
  /** The leases this text took; Fonts the application named in a stack are not among them. */
  readonly fonts: readonly Font<RasterFormatMetadata>[];
}

type PathSegment = string | number;

/**
 * The Font leases one text took for the FontFace selections it names: as its font, in a font stack, or in a span.
 * Each face resolves to a Font leased from the text's own handle when the text binds it, and the lease lives while
 * the text still names that input. The faces themselves belong to the application and are never disposed here.
 */
export class TextFontFaceLeases {
  readonly #fonts: GlyphHandleFonts;
  /** Keyed by the FontFace selection or face-bearing stack the application wrote. */
  readonly #leases = new Map<object, FontFaceLease>();

  constructor(fonts: GlyphHandleFonts) {
    this.#fonts = fonts;
  }

  /** Resolves a face or a face-bearing stack to Fonts from this handle; any other selection is returned as given. */
  font<Selection extends FontFaceSelectionInput<RasterFormatMetadata>>(
    selection: Selection,
    path: readonly PathSegment[] = ['font'],
  ): FontSelection<FontSelectionInputRaster<Selection>> {
    type Resolved = FontSelection<FontSelectionInputRaster<Selection>>;
    if (!isFontFaceSelection(selection) && !isFontFaceStack(selection)) {
      validatingInput(path, () => assertFontFaceLive(selection));
      return selection as unknown as Resolved;
    }
    const existing = this.#leases.get(selection);
    if (existing !== undefined) return existing.selection as Resolved;
    const lease = validatingInput(path, () => this.#lease(selection));
    this.#leases.set(selection, lease);
    return lease.selection as Resolved;
  }

  /** Resolves every span font of formatted text; text that names no FontFace is returned as given. */
  text<Format extends RasterFormatMetadata>(
    input: TextInput<Format>,
    path: readonly PathSegment[] = ['text'],
  ): FontFaceResolvedText<Format> {
    // Content that is not formatted text is returned for the text's own validation to refuse.
    if (typeof input !== 'object' || input === null) return input as FontFaceResolvedText<Format>;
    const spans: unknown = Reflect.get(input, 'spans');
    if (!Array.isArray(spans)) return input as FontFaceResolvedText<Format>;
    let resolved: object[] | undefined;
    for (let index = 0; index < spans.length; index += 1) {
      const span: unknown = spans[index];
      const font = typeof span === 'object' && span !== null ? (span as ParagraphSpan<Format>).font : undefined;
      const next = font === undefined ? font : this.font(font, [...path, 'spans', index, 'font']);
      if (next === font) {
        resolved?.push(span as object);
        continue;
      }
      resolved ??= spans.slice(0, index) as object[];
      resolved.push(Object.freeze({ ...(span as object), font: next }));
    }
    return (
      resolved === undefined ? input : Object.freeze({ ...input, spans: Object.freeze(resolved) })
    ) as FontFaceResolvedText<Format>;
  }

  /** Releases every lease whose Font is no longer named by the text's font or by one of its spans. */
  retain(
    font: FontSelection<RasterFormatMetadata> | undefined,
    spans: readonly { readonly font?: FontSelection<RasterFormatMetadata> | undefined }[],
  ): void {
    if (this.#leases.size === 0) return;
    for (const [input, lease] of this.#leases) {
      if (lease.selection === font || spans.some((span) => span.font === lease.selection)) continue;
      this.#leases.delete(input);
      release(lease);
    }
  }

  dispose(): void {
    const leases = [...this.#leases.values()];
    this.#leases.clear();
    for (const lease of leases) release(lease);
  }

  #lease(
    selection: FontFaceSelection | FontStack<RasterFormatMetadata, Font<RasterFormatMetadata> | FontFaceSelection>,
  ): FontFaceLease {
    if (isFontFaceSelection(selection)) {
      const font = this.#fonts.acquire(selection);
      return { selection: font, fonts: [font] };
    }
    const leased: Font<RasterFormatMetadata>[] = [];
    try {
      const fonts = selection.fonts.map((member) => {
        if (isImmutableFont(member)) return member;
        const font = this.#fonts.acquire(member);
        leased.push(font);
        return font;
      });
      // A face and a Font loaded from it, or two selections a handle resolves to one format, are the same font.
      const variants = new Set<object>();
      for (const font of fonts) {
        const variant = immutableFontVariantIdentity(font);
        if (variants.has(variant)) {
          throw new TypeError('font stack cannot contain the same font more than once on this handle');
        }
        variants.add(variant);
      }
      return { selection: createFontStack(fonts[0]!, ...fonts.slice(1)), fonts: leased };
    } catch (error) {
      for (const font of leased) font.dispose();
      throw error;
    }
  }
}

function release(lease: FontFaceLease): void {
  for (const font of lease.fonts) font.dispose();
}

/** @internal The FontFace selections a font input names, alone or in a stack, in stack order; none for a Font. */
export function namedFontFaces(selection: unknown): readonly FontFaceSelection[] {
  if (isFontFaceSelection(selection)) return [selection];
  if (!isFontFaceStack(selection)) return [];
  return selection.fonts.filter((member): member is FontFaceSelection => !isImmutableFont(member));
}
