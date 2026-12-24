//! A flat paragraph after any edit must hold the bits the retained engine's cold layout of the
//! same text holds: clusters, breaks, advances, lines and every stored field of every record.
//! Positions are the exception: the two engines measure them from different origins, so they agree
//! to the rounding of the `f32`s they are stored in. Against a flat paragraph set at once, an
//! edited one draws the same bits, positions included.
//!
//! `FLAT_STEPS` and `FLAT_SEED` widen or replay a run.
//! `cargo test --release --features oracle,flat --test flat_equals_cold -- --nocapture`

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    ops::Range,
    path::PathBuf,
    time::{Duration, Instant},
};

use pmndrs_glyph_shaper::engine::{
    EngineError,
    flat::{
        DecorationRow, FlatChange, FlatContext, FlatDraw, FlatLine, FlatOwner, FlatParagraph,
        FlatPublisher, FlatSettings, FlatStyle, FlatStyles, FlatTable, FlatText, SemanticRecord,
    },
    oracle::{
        capture::capture,
        corpus::grapheme_boundaries,
        fonts::{FontLibrary, FontRoot, font_spec},
        fuzz::{nests, remap_spans},
        lanes::Capture,
        matrix::utf16,
        model::{
            Decoration, FIRST_STACK_HANDLE, Layout, Model, Paint, RootStyle, Span, SpanStyle,
            TextEdit,
        },
        rng::Rng,
        session::{HostBuffers, Route, Session},
    },
    render_plan::{DrawRecord, PrimitiveRecord},
};

const FONT_SIZE: f32 = 24.0;
const DECORATION_LINE_THROUGH: u32 = 4;
const FOREGROUND: u32 = 0xff33_66cc;
/// The cluster flag of a chunk whose prefix is negative: a cache of the retained engine.
const CHUNK_NEGATIVE: u8 = 1 << 5;

#[derive(Clone, Copy, Debug)]
struct FlatConfig {
    font_stack: u32,
    font_size: f32,
    line_height: f32,
    letter_spacing: f32,
    word_spacing: f32,
    raster_pixel_ratio: f32,
    foreground_rgba: u32,
    width: f32,
    wrap: u8,
    direction: u8,
    decorations: u32,
}

impl FlatConfig {
    fn styles(self, units: usize) -> FlatStyles {
        let style = FlatStyle {
            font_stack: self.font_stack,
            font_size: self.font_size,
            line_height: self.line_height,
            letter_spacing: self.letter_spacing,
            word_spacing: self.word_spacing,
            raster_pixel_ratio: self.raster_pixel_ratio,
            foreground_rgba: self.foreground_rgba,
            direction: self.direction,
            decorations: self.decorations,
        };
        style.over(units)
    }
}

type Done = Result<(), EngineError>;

/// Changes of one thing.
trait Changes: Sized {
    fn new(context: &mut FlatContext<'_>, config: FlatConfig) -> Result<Self, EngineError>;
    fn update(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
        styles: Option<FlatStyles>,
    ) -> Done;
    fn resize(&mut self, context: &mut FlatContext<'_>, width: f32) -> Done;
    fn set_text(&mut self, context: &mut FlatContext<'_>, text: &[u16]) -> Done;
    fn replace(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Done;
}

impl Changes for FlatParagraph {
    fn new(context: &mut FlatContext<'_>, config: FlatConfig) -> Result<Self, EngineError> {
        let mut flat = Self::default();
        let change = FlatChange {
            text: None,
            styles: Some(config.styles(0)),
            settings: Some(FlatSettings {
                width: config.width,
                wrap: config.wrap,
            }),
        };
        flat.apply(context, change).map(|()| flat)
    }

    fn update(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
        styles: Option<FlatStyles>,
    ) -> Done {
        let text = Some(FlatText {
            start,
            removed,
            inserted,
        });
        let change = FlatChange {
            text,
            styles,
            settings: None,
        };
        self.apply(context, change)
    }

    fn resize(&mut self, context: &mut FlatContext<'_>, width: f32) -> Done {
        let settings = Some(FlatSettings {
            width,
            ..self.settings()
        });
        let change = FlatChange {
            settings,
            ..FlatChange::default()
        };
        self.apply(context, change)
    }

    fn set_text(&mut self, context: &mut FlatContext<'_>, text: &[u16]) -> Done {
        self.update(context, 0, self.text().len(), text, None)
    }

    fn replace(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Done {
        self.update(context, start, removed, inserted, None)
    }
}

/// Where the fonts are that the repository does not hold.
fn fetched_fonts() -> Option<PathBuf> {
    std::env::var_os("GLYPH_ADVERSARIAL_FONTS").map(PathBuf::from)
}

fn library(keys: &[&str]) -> FontLibrary {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut library = FontLibrary::default();
    for key in keys {
        let font = font_spec(key).expect("a font the oracle names");
        let root = match font.root {
            FontRoot::Repository => root.join("../../../../benches/fixtures/fonts"),
            FontRoot::Synthetic => root.join("src/engine/adversarial-fonts"),
            _ => fetched_fonts().expect("the case was skipped"),
        };
        let bytes = fs::read(root.join(font.path)).expect("read the font");
        library.insert(key, bytes).expect("prepare the font");
    }
    library
}

struct Case {
    /// The stack, and the name of the case.
    fonts: &'static [&'static str],
    /// What edits insert; the text starts as many of them.
    pieces: &'static [&'static str],
}

/// Letters that `made-rules` changes for what stands beside them, and ends that change them back.
const RULES: &[&str] = &[
    "bacdde", "efg", "ijk", "ijl", "mnop", "noq", "rstu", "stv", "c", "d", "k", "p", "u", " ",
];

const LATIN: &[&str] = &[
    "the ",
    "quick ",
    "office ",
    "affluent ",
    "AVATAR ",
    "To ",
    "Wa",
    "fi",
    "ffi",
    "f",
    "i",
    "l",
    " ",
    "  ",
    "a",
    "e\u{301}",
    "o\u{308}\u{304}",
    ". ",
    ", ",
    "-",
    "\u{2014}",
    "1",
    "2/3 ",
    "\n",
    "\u{2028}",
    "extraordinarily",
    "(",
    ")",
    "\u{201c}",
    "\u{201d} ",
    "\u{a0}",
    "T",
    "y",
    "\r\n",
];

/// What every Latin fixture draws, so no edit needs a fallback font.
const PLAIN: &[&str] = &[
    "the ",
    "quick ",
    "office ",
    "affluent ",
    "AVATAR ",
    "To ",
    "Wa",
    "fi",
    "ffi",
    "f",
    "i",
    "l",
    " ",
    "  ",
    "a",
    ". ",
    ", ",
    "-",
    "1",
    "2 ",
    "\n",
    "extraordinarily",
    "(",
    ")",
    "T",
    "y",
    "love ",
    "th",
];

/// Characters whose levels depend on text far from them stand among the letters.
const BIDI: &[&str] = &[
    "\u{627}\u{644}\u{646}\u{635} ",
    "\u{643}\u{62a}\u{627}\u{628}",
    "\u{644}\u{627}",
    "\u{628}\u{64e}\u{651}",
    "\u{648}",
    "\u{647}\u{647}\u{647} ",
    " ",
    "  ",
    "the ",
    "office",
    "AV",
    "42",
    " 1,234.5 ",
    "\u{662}\u{660}",
    "(",
    ")",
    "[\u{641}\u{64a}]",
    "100% ",
    "\u{60c} ",
    ". ",
    "-",
    "+",
    "\n",
    "\r\n",
    "\u{2028}",
    "\u{200f}",
    "\u{200e}",
    "\u{200d}",
    "\u{200c}",
    "\u{202b}",
    "\u{202e}abc\u{202c}",
    // Signs that go before a letter and are one grapheme with it, at a level of their own.
    "\u{600}",
    "\u{6dd}\u{627}",
    "\u{600}7",
    "\u{202e}a\t\u{301}b\u{202c}",
    "\t",
    "\u{301}",
];

const ARABIC: &[&str] = &[
    "\u{627}\u{644}\u{646}\u{635} ",
    "\u{643}\u{62a}\u{627}\u{628} ",
    "\u{644}\u{627}",
    "\u{628}\u{64e}\u{651}",
    "\u{627}\u{644}\u{644}\u{647} ",
    "\u{64a}\u{645}\u{643}\u{646} ",
    "\u{639}\u{631}\u{628}\u{64a} ",
    "\u{648}",
    "\u{64e}",
    " ",
    "\u{60c} ",
    ". ",
    "\n",
];

/// Text the shaper turns around: signs and digits in a right-to-left line, and letters under an
/// override.
const TURNED: &[Case] = &[
    Case {
        fonts: &["inter"],
        pieces: SIGNS,
    },
    Case {
        fonts: &["amiri"],
        pieces: &[
            "\u{202d}\u{643}\u{62a}\u{628}",
            "\u{202d}\u{627}\u{644}\u{644}\u{647}",
            "\u{628}",
            "\u{64a}\u{645}\u{643}\u{646}",
            "\u{202c}",
            "(",
            " ",
        ],
    },
];

const SIGNS: &[&str] = &[
    "(",
    ")",
    "->",
    "<-",
    "--",
    ": ",
    "=",
    "1",
    "2",
    " ",
    "\u{202e}To->\u{202c}",
];

/// Fonts that kern through a legacy `kern` table alone.
const KERN_TABLE: &[Case] = &[
    Case {
        fonts: &["kern-only"],
        // Text the table can kern flags the whole run; digits alone may not.
        pieces: &[
            "AVATAR ",
            "To",
            "Ty",
            "P.",
            "L'",
            "11",
            "1 7",
            "()",
            " ",
            "  ",
            "the ",
            "office",
            "A\u{301}V",
            "\n",
        ],
    },
    Case {
        fonts: &["kern-only-synth"],
        pieces: &[
            "AVATAR ",
            "To",
            "Ty",
            "P.",
            "L'",
            "11",
            "1 7",
            "()",
            " ",
            "  ",
            "the ",
            "office",
            "A\u{301}V",
            "\n",
        ],
    },
];

const CASES: &[Case] = &[
    Case {
        fonts: &["amiri"],
        pieces: BIDI,
    },
    Case {
        fonts: &["amiri"],
        pieces: ARABIC,
    },
    Case {
        fonts: &["inter"],
        pieces: &[
            "the ",
            "AVATAR ",
            "office",
            "To",
            " ",
            "  ",
            "42 ",
            "1,5",
            "(",
            ")",
            "[a]",
            ". ",
            "+",
            "\n",
            "\u{200f}",
            "\u{200e}",
            "\u{202e}",
            "\u{202e}Wave\u{202c}",
            "\u{202d}",
            "\u{202c}",
            "\u{202b}",
            "e\u{301}",
        ],
    },
    Case {
        fonts: &["inter"],
        pieces: LATIN,
    },
    Case {
        fonts: &["made-rules"],
        pieces: RULES,
    },
    Case {
        fonts: &["fredoka"],
        pieces: PLAIN,
    },
    Case {
        fonts: &["source-serif"],
        pieces: LATIN,
    },
    Case {
        fonts: &["dancing-script"],
        pieces: PLAIN,
    },
    Case {
        fonts: &["devanagari"],
        pieces: &[
            "\u{915}\u{94d}\u{937}",
            "\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} ",
            "\u{939}\u{93f}\u{928}\u{94d}\u{926}\u{940} ",
            "\u{930}\u{94d}",
            "\u{93f}",
            "\u{94d}",
            "\u{915}",
            " ",
            "\n",
            "\u{964} ",
        ],
    },
    Case {
        fonts: &["cjk-jp"],
        pieces: &[
            "\u{5b57}",
            "\u{6f22}\u{5b57}",
            "\u{3042}",
            "\u{30a2}\u{30fc}",
            "\u{3002}",
            "\u{300c}",
            "\u{300d}",
            "abc ",
            "\n",
            "\u{3001}",
        ],
    },
];

/// Text whose glyphs come from several fonts, and some from none.
const FALLBACK: &[Case] = &[
    Case {
        fonts: &["inter", "amiri", "devanagari", "cjk-jp"],
        pieces: &[
            "the ",
            "office ",
            "AV",
            "e\u{301}",
            " ",
            "42",
            ". ",
            "\u{627}\u{644}\u{646}\u{635} ",
            "\u{643}\u{62a}\u{627}\u{628}",
            "\u{628}\u{64e}\u{651}",
            "\u{60c} ",
            "\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} ",
            "\u{915}\u{94d}\u{937}",
            "\u{93f}",
            "\u{6f22}\u{5b57}",
            "\u{3042}\u{30a2}",
            "\u{3002}",
            "\u{300c}",
            "\u{1f600}",
            "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}",
            "\u{2603}",
            "\u{fe0f}",
            "\u{200d}",
            "\u{25cc}",
            "\n",
        ],
    },
    // Letters one by one, in one script, between fonts whose shaping reaches across letters.
    Case {
        fonts: &["fredoka", "source-serif", "inter"],
        pieces: &[
            "To Wa ",
            "AVATAR ",
            "\u{416}\u{430}",
            "\u{3b1}\u{3b2} ",
            "\u{1ea}",
            "V\u{1ea}V ",
            "office",
            "f\u{1e9e}i",
            "a\u{301}\u{323}",
            "\u{259}",
            "\u{2192}",
            "x",
            "y ",
            "\u{308}",
            "extra\u{1ea}ordinarily",
            "\u{2713}",
            " ",
            "\n",
        ],
    },
    Case {
        fonts: &["inter", "amiri"],
        pieces: BIDI,
    },
    Case {
        fonts: &["dot-gothic", "cjk-jp"],
        pieces: &[
            "\u{6f22}\u{5b57}",
            "\u{3042}",
            "\u{30a2}\u{30fc}",
            "\u{9f98}",
            "\u{9f49}\u{7c72}",
            "\u{3002}",
            "\u{300c}",
            "\u{300d}",
            "abc ",
            "\u{2160}",
            "\u{20bb7}",
            "\u{845b}\u{e0100}",
            "\u{3099}",
            "\n",
        ],
    },
    // Two right-to-left scripts, isolates and embeddings.
    Case {
        fonts: &["inter", "hebrew", "amiri"],
        pieces: &[
            "\u{5e9}\u{5dc}\u{5d5}\u{5dd} ",
            "\u{5d1}\u{5b0}\u{5bc}",
            "\u{5d0}",
            "\u{5be}",
            "\u{5f4}",
            "\u{627}\u{644}\u{646}\u{635} ",
            "\u{643}\u{62a}",
            "the ",
            "AV",
            "42 ",
            "1,234.5",
            "(",
            ")",
            "\u{2066}",
            "\u{2067}",
            "\u{2068}",
            "\u{2069}",
            "\u{2067}\u{5d0} a\u{2069}",
            "\u{202b}",
            "\u{202c}",
            "\u{20aa}",
            " ",
            "\n",
        ],
    },
    Case {
        fonts: &["inter", "emoji"],
        pieces: &[
            "the ",
            "AV",
            "\u{1f600}",
            "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467} ",
            "\u{1f44d}\u{1f3fd}",
            "\u{1f3fd}",
            "\u{1f1fa}\u{1f1f8}",
            "\u{1f1fa}",
            "1\u{fe0f}\u{20e3}",
            "\u{2764}\u{fe0f}",
            "\u{2764}",
            "\u{200d}",
            "\u{fe0f}",
            "# ",
            "\n",
        ],
    },
    Case {
        fonts: &["thai", "bengali", "hangul", "nastaliq"],
        pieces: &[
            "\u{e2a}\u{e27}\u{e31}\u{e2a}\u{e14}\u{e35} ",
            "\u{e17}\u{e35}\u{e48}",
            "\u{e33}",
            "\u{995}\u{9cd}\u{9b7}",
            "\u{9ac}\u{9be}\u{982}\u{9b2}\u{9be} ",
            "\u{9bf}",
            "\u{9cb}",
            "\u{d55c}\u{ae00} ",
            "\u{1112}\u{1161}\u{11ab}",
            "\u{1161}",
            "\u{627}\u{631}\u{62f}\u{648} ",
            "\u{6a9}\u{6cc}",
            "\u{6d4} ",
            "abc ",
            " ",
            "\n",
        ],
    },
];

fn model(text: &[u16], width: f32, spacing: (f32, f32), direction: u8) -> Model {
    let mut root = RootStyle {
        font_size: FONT_SIZE,
        direction,
        ..RootStyle::default()
    };
    (root.letter_spacing, root.word_spacing) = spacing;
    root.paint.foreground = Some(FOREGROUND);
    Model {
        text: text.to_vec(),
        root,
        layout: Layout {
            width,
            ..Layout::default()
        },
        ..Model::default()
    }
}

/// Sets the whole text, also after an error.
fn set_whole(
    flat: &mut FlatParagraph,
    context: &mut FlatContext<'_>,
    text: &[u16],
    styles: FlatStyles,
) -> Done {
    flat.update(context, 0, flat.text().len(), text, Some(styles))
}

/// A model whose spans are `spans`.
fn styled(model: Model, spans: &[Span]) -> Model {
    Model {
        spans: spans.to_vec(),
        ..model
    }
}

/// Lines along the text: any of the three, some with a thickness or an offset of their own.
fn decoration(rng: &mut Rng) -> Decoration {
    Decoration {
        flags: 1 + rng.below(7) as u32,
        style: rng.below(3) as u8,
        rgba: [0xff00_00ff, 0x80ff_0000][rng.below(2)],
        thickness: [0.0, 0.0, 3.0][rng.below(3)],
        offset: [0.0, 0.0, -2.5][rng.below(3)],
    }
}

/// One property, or two, that a span sets.
fn span_style(rng: &mut Rng, stacks: usize) -> SpanStyle {
    let mut style = SpanStyle::default();
    for _ in 0..1 + rng.below(2) {
        match rng.below(if stacks == 1 { 13 } else { 16 }) {
            0 | 1 => style.font_size = Some([9.0, 13.0, 40.0][rng.below(3)]),
            2 => style.letter_spacing = Some([1.0, -0.5][rng.below(2)]),
            3 => style.word_spacing = Some([4.0, -1.0][rng.below(2)]),
            4 => style.baseline_shift = Some([7.0, -5.0][rng.below(2)]),
            5 => style.line_height = Some([0.6, 2.0][rng.below(2)]),
            6 => style.direction = Some([1, 2][rng.below(2)]),
            7 => style.foreground = Some(0x80_20_40_c0),
            8 => {
                let features = [(b"liga", 0), (b"kern", 0), (b"calt", 0), (b"tnum", 1)];
                let (tag, value) = features[rng.below(features.len())];
                style.feature = Some((*tag, value));
            }
            9 => style.language = Some(["tr", "ur", "mr", "ja"][rng.below(4)]),
            11 | 12 => style.paint.decoration = Some(decoration(rng)),
            13.. => style.font_stack = Some(rng.below(stacks) as u32),
            _ => {
                style.paint = Paint {
                    material: Some(1 + rng.below(2) as u32),
                    opacity: Some(0.4),
                    outline: Some((0xff00_ff00, 1.5)),
                    shadow: Some((0x8000_0000, 1.0, 2.0)),
                    ..style.paint
                }
            }
        }
    }
    style
}

/// Adds a span, drops one, or gives one another style. Says what it did.
fn change_spans(
    rng: &mut Rng,
    spans: &mut Vec<Span>,
    text: &[u16],
    stacks: usize,
) -> Option<String> {
    let bounds = grapheme_boundaries(text);
    if !spans.is_empty() && rng.chance(1, 2) {
        let at = rng.below(spans.len());
        return Some(if rng.chance(1, 2) {
            let span = spans.remove(at);
            format!("drop span {}..{}", span.start, span.end)
        } else {
            spans[at].style = span_style(rng, stacks);
            format!("restyle {:?}", spans[at])
        });
    }
    let first = rng.below(bounds.len());
    let most = [3, 20, 200][rng.below(3)];
    let reach = 1 + rng.below(most);
    let last = (first + reach).min(bounds.len() - 1);
    let span = Span {
        id: spans.iter().map(|span| span.id).max().unwrap_or(1) + 1,
        start: bounds[first],
        end: bounds[last],
        style: span_style(rng, stacks),
    };
    (first < last && nests(spans, span)).then(|| {
        spans.push(span);
        format!("add {span:?}")
    })
}

/// The rectangles under, over and through the text.
/// The ones under the glyphs, then the ones over them.
fn decoration_rows(flat: &FlatParagraph) -> Vec<DecorationRow> {
    let layers = flat.decoration_layers();
    layers
        .iter()
        .flat_map(|layer| &layer.rows)
        .copied()
        .collect()
}

fn compare_decorations(flat: &FlatParagraph, cold: &Capture) -> Result<(), String> {
    let lane = |name: &str| cold.u32_rows(&format!("positioned.decoration.{name}"));
    let [kinds, colors, materials] = ["flags", "color", "material_id"].map(lane);
    let styles = u8_rows(cold, "positioned.decoration.style");
    let [inline, width, block, height] = [
        "inline_start",
        "inline_extent",
        "block_start",
        "block_extent",
    ]
    .map(lane);
    let [first, last, baseline] = ["glyph_start", "glyph_end", "baseline"]
        .map(|name| cold.u32_rows(&format!("decorated.{name}")));
    // The retained engine lists them line by line and sorts them where it draws them.
    let mut order: Vec<usize> = (0..kinds.len()).collect();
    order.sort_by_key(|at| kinds[*at] == DECORATION_LINE_THROUGH);
    let rows = decoration_rows(flat);
    if rows.len() != order.len() {
        return Err(format!("{} decorations, cold {}", rows.len(), order.len()));
    }
    for (at, (row, cold)) in rows.iter().zip(order).enumerate() {
        let index = |glyph: u32| (glyph as f32).to_bits();
        let exact = [
            (row.f32s[1], block[cold]),
            (row.f32s[3], height[cold]),
            (row.f32s[4], baseline[cold]),
            (row.f32s[5], index(first[cold])),
            (row.f32s[6], index(last[cold])),
            (row.u32s[2], colors[cold]),
            (row.u32s[3], kinds[cold] | u32::from(styles[cold]) << 8),
            (row.material, materials[cold]),
        ];
        if let Some(field) = exact.iter().position(|(flat, cold)| flat != cold) {
            return Err(format!(
                "decoration {at} field {field}: {row:?}, {exact:x?}"
            ));
        }
        // The pen of the retained engine sums the line in other steps.
        for (flat, cold) in [(row.f32s[0], inline[cold]), (row.f32s[2], width[cold])] {
            let (flat, cold) = (f32::from_bits(flat), f32::from_bits(cold));
            if (flat - cold).abs() > flat.abs().max(cold.abs()) * f32::EPSILON {
                return Err(format!("decoration {at}: {flat}, cold {cold}"));
            }
        }
    }
    Ok(())
}

/// Whether the draws read the resources and programs the retained engine's glyphs do.
fn compare_draws(flat: &FlatParagraph, cold: &Capture) -> Result<(), String> {
    let draws = flat.draws();
    let key = |draw: &FlatDraw| {
        [
            draw.technique,
            u32::from(draw.program_variant),
            draw.resource.id,
            draw.material,
        ]
    };
    if draws.windows(2).any(|pair| key(&pair[0]) == key(&pair[1])) {
        return Err("two draws that one can draw".into());
    }
    let mut keys = Vec::new();
    let mut next = 0;
    for record in flat.drawn_records() {
        while draws
            .get(next)
            .is_some_and(|draw| draw.record_start + draw.record_count <= record)
        {
            next += 1;
        }
        let draw = draws
            .get(next)
            .filter(|draw| draw.record_start <= record)
            .ok_or_else(|| format!("no draw holds record {record}"))?;
        keys.push(key(draw));
    }
    for (at, lane) in ["technique", "program_variant", "resource_id", "material_id"]
        .iter()
        .enumerate()
    {
        let drawn: Vec<u32> = keys.iter().map(|key| key[at]).collect();
        same(
            lane,
            &drawn,
            &cold.u32_rows(&format!("gather.glyph.{lane}")),
        )?;
    }
    Ok(())
}

fn u8_rows(capture: &Capture, name: &str) -> Vec<u8> {
    capture
        .lane(name)
        .map_or_else(Vec::new, |lane| lane.bytes.clone())
}

fn f64_rows(capture: &Capture, name: &str) -> Vec<u64> {
    capture.lane(name).map_or_else(Vec::new, |lane| {
        lane.bytes
            .chunks_exact(8)
            .map(|row| u64::from_le_bytes(row.try_into().unwrap()))
            .collect()
    })
}

fn same<T: PartialEq + std::fmt::Debug>(name: &str, flat: &[T], cold: &[T]) -> Result<(), String> {
    if flat == cold {
        return Ok(());
    }
    let at = flat.iter().zip(cold).position(|(a, b)| a != b);
    Err(format!(
        "{name}: flat {} rows, cold {} (last {:?} / {:?}), first difference {at:?}: {:?} / {:?}",
        flat.len(),
        cold.len(),
        &flat[flat.len().saturating_sub(2)..],
        &cold[cold.len().saturating_sub(2)..],
        at.map(|at| &flat[at]),
        at.map(|at| &cold[at]),
    ))
}

/// What a host reads of the size, its glyph info included.
fn compare_measurement(
    flat: &mut FlatParagraph,
    drawn: &Drawn,
    cold: &Capture,
) -> Result<(), String> {
    let mut own = Vec::new();
    flat.measure(&mut own, true)
        .map_err(|error| format!("{error:?}"))?;
    type Whole = fn(&SemanticRecord) -> u32;
    let whole: [(&str, Whole); 6] = [
        ("kind", |own| own.kind.into()),
        ("flags", |own| own.flags.into()),
        ("text_start", |own| own.text_start),
        ("text_end", |own| own.text_end),
        ("item_start", |own| own.item_start),
        ("item_count", |own| own.item_count),
    ];
    type Real = fn(&SemanticRecord) -> f32;
    let real: [(&str, Real); 10] = [
        ("inline_start", |own| own.inline_start),
        ("block_start", |own| own.block_start),
        ("inline_extent", |own| own.inline_extent),
        ("block_extent", |own| own.block_extent),
        ("inline_advance", |own| own.inline_advance),
        ("ascent", |own| own.ascent),
        ("min_content_width", |own| own.min_content_width),
        ("max_content_width", |own| own.max_content_width),
        ("cap_height_top", |own| own.cap_height_top),
        ("x_height_top", |own| own.x_height_top),
    ];
    let whole = whole.map(|(name, of)| (name, own.iter().map(of).collect::<Vec<u32>>()));
    let bits = real.map(|(name, of)| {
        let bits: Vec<u32> = own.iter().map(|own| of(own).to_bits()).collect();
        (name, bits)
    });
    let lanes = whole.into_iter().chain(bits);
    for (name, own) in lanes {
        let lane = format!("view.measured_after.{name}");
        same(&lane, &own, &cold.u32_rows(&lane))?;
    }
    // The ink is what is drawn, and lies within the retained engine's, which takes in blanks.
    let ink = |own: &SemanticRecord| {
        let start = [own.ink_inline_start, own.ink_block_start];
        let extent = [own.ink_inline_extent, own.ink_block_extent];
        [start, [start[0] + extent[0], start[1] + extent[1]]]
    };
    let join = |[start, end]: [[f32; 2]; 2], [from, to]: [[f32; 2]; 2]| {
        let start = [start[0].min(from[0]), start[1].min(from[1])];
        [start, [end[0].max(to[0]), end[1].max(to[1])]]
    };
    let none = [[f32::MAX; 2], [f32::MIN; 2]];
    let near = |one: [[f32; 2]; 2], other: [[f32; 2]; 2]| {
        let mut pairs = one.iter().flatten().zip(other.iter().flatten());
        pairs.all(|(one, other)| (one - other).abs() <= 1e-3 + other.abs() * 1e-5)
    };
    let rows = drawn.rows.iter().zip(&drawn.placements);
    let rows = rows.map(|(row, place)| {
        let [x, y, width, height] = [0, 1, 2, 3].map(|field| f32::from_bits(row[field]));
        let [x, y] = [x + place[0], y + place[1]];
        [[x, y], [x + width, y + height]]
    });
    let rows = rows.fold(none, join);
    if rows != none && !near(ink(&own[0]), rows) {
        return Err(format!("ink {:?}, drawn {rows:?}", ink(&own[0])));
    }
    let lane = |name: &str| -> Vec<f32> {
        let rows = cold.u32_rows(&format!("view.measured_after.{name}"));
        rows.into_iter().map(f32::from_bits).collect()
    };
    let [x, y, width, height] = [
        "ink_inline_start",
        "ink_block_start",
        "ink_inline_extent",
        "ink_block_extent",
    ]
    .map(lane);
    for (at, own) in own.iter().enumerate() {
        let theirs = [[x[at], y[at]], [x[at] + width[at], y[at] + height[at]]];
        let own = ink(own);
        if own != [[0.0; 2]; 2] && !near(join(own, theirs), theirs) {
            return Err(format!("ink {at}: {own:?} is not within {theirs:?}"));
        }
    }
    Ok(())
}

fn compare(flat: &mut FlatParagraph, cold: &Capture) -> Result<(), String> {
    compare_decorations(flat, cold)?;
    if cold.lane("cluster.flags").is_some() {
        same(
            "starts",
            flat.cluster_starts(),
            &cold.u32_rows("cluster.text_start"),
        )?;
        let flags = |rows: Vec<u8>| -> Vec<u8> {
            rows.into_iter()
                .map(|flags| flags & !CHUNK_NEGATIVE)
                .collect()
        };
        let cold_flags = cold
            .lane("cluster.flags")
            .map_or(1, |lane| lane.kind.width());
        let raw: Vec<u8> = u8_rows(cold, "cluster.flags")
            .into_iter()
            .step_by(cold_flags)
            .collect();
        let mut raw = flags(raw);
        let flags = flags(flat.cluster_flags().collect());
        // The retained engine offers no break that shaping reaches across once a paragraph holds
        // any right-to-left text.
        for (flat, cold) in flags.iter().zip(&mut raw) {
            if flat & CORRECTED == CORRECTED && *cold & CORRECTED == 0 {
                *cold |= CORRECTED;
            }
        }
        same("flags", &flags, &raw)?;
        let advances: Vec<u64> = flat
            .cluster_advances()
            .iter()
            .map(|v| v.to_bits())
            .collect();
        same("advances", &advances, &f64_rows(cold, "cluster.advance"))?;
        let lines = flat.lines();
        let starts: Vec<u32> = lines.iter().map(|line| line.cluster_start).collect();
        let ends: Vec<u32> = lines.iter().map(|line| line.cluster_end).collect();
        same(
            "line starts",
            &starts,
            &cold.u32_rows("flow.fragment.cluster_start"),
        )?;
        same(
            "line ends",
            &ends,
            &cold.u32_rows("flow.fragment.cluster_end"),
        )?;
        let advances: Vec<u64> = lines.iter().map(|line| line.advance.to_bits()).collect();
        same(
            "line advances",
            &advances,
            &f64_rows(cold, "flow.fragment.advance"),
        )?;
    }
    let drawn = Drawn::of(flat)?;
    compare_measurement(flat, &drawn, cold)?;
    let indices: Vec<u32> = drawn.others.iter().map(|row| row[1]).collect();
    same("glyph index", &indices, &cold.u32_rows("gather.u32.09"))?;
    // The engines name clusters differently, but the same glyphs share one.
    let mut clusters = BTreeMap::new();
    let mut names = BTreeMap::new();
    for (row, theirs) in drawn.others.iter().zip(cold.u32_rows("gather.u32.01")) {
        if *clusters.entry(row[0]).or_insert(theirs) != theirs
            || *names.entry(theirs).or_insert(row[0]) != row[0]
        {
            return Err(format!("cluster {} is {theirs}", row[0]));
        }
    }
    if drawn.others.iter().any(|row| row[2..] != [0, 0]) {
        return Err("another transform or region".into());
    }
    let translations =
        ["inline", "block"].map(|axis| cold.u32_rows(&format!("gpu.glyph.translation_{axis}")));
    if drawn.placements.len() != translations[0].len() {
        return Err(format!(
            "{} drawn, cold {}",
            drawn.placements.len(),
            translations[0].len()
        ));
    }
    for field in 0..FIELDS {
        let rows = cold.u32_rows(&format!("gather.f32.{field:02}"));
        let bits: Vec<u32> = drawn.rows.iter().map(|row| row[field]).collect();
        // A field that is a position on an axis; the two engines split it differently.
        let axis = match field {
            0 | 6 => 0,
            1 | 7 => 1,
            _ => {
                same(&format!("f32 {field}"), &bits, &rows)?;
                continue;
            }
        };
        for (at, (bits, row)) in bits.iter().zip(&rows).enumerate() {
            let (flat, flat_origin) = (f32::from_bits(*bits), drawn.placements[at][axis]);
            let (cold, cold_origin) =
                (f32::from_bits(*row), f32::from_bits(translations[axis][at]));
            let apart =
                f64::from(flat) + f64::from(flat_origin) - f64::from(cold) - f64::from(cold_origin);
            // Each side rounds two values to f32; nothing else may differ.
            let reach = flat_origin.abs().max(cold_origin.abs()) + flat.abs().max(cold.abs());
            if apart.abs() > f64::from(reach) * f64::from(f32::EPSILON) {
                return Err(format!(
                    "f32 {field} row {at}: {flat} from {flat_origin}, cold {cold} from {cold_origin}"
                ));
            }
        }
    }
    Ok(())
}

/// The flags of a cluster that a line can end after, though shaping reaches across.
const CORRECTED: u8 = 1 << 3 | 1 << 6;

/// Whether a line begins or ends at a corrected break and holds a character that another one's
/// glyph draws. The retained engine gives that character letter spacing in the paragraph and none
/// in an edge that is shaped again; here both have it.
fn has_a_ligature_at_an_edge(flat: &FlatParagraph, cold: &Capture) -> bool {
    let flags: Vec<u8> = flat.cluster_flags().collect();
    let corrected = |end: u32| end > 0 && flags[end as usize - 1] & CORRECTED == CORRECTED;
    let glyphs = cold.u32_rows("cluster.glyph_count");
    let joined = |cluster: u32| glyphs[cluster as usize] == 0;
    flat.lines().iter().any(|line| {
        (corrected(line.cluster_start) || corrected(line.cluster_end))
            && (line.cluster_start..line.cluster_end).any(joined)
    })
}

/// Whether `text` holds letters or controls that turn some of it right to left.
fn holds_right_to_left(text: &[u16]) -> bool {
    text.iter().any(
        |unit| matches!(unit, 0x590..=0x8ff | 0x200f | 0x202e | 0xfb1d..=0xfdff | 0xfe70..=0xfefc),
    )
}

/// Whether the retained engine places the space that ends a line otherwise.
///
/// UAX 9 gives the space or control that ends a line of left-to-right text the paragraph's level, so in a
/// right-to-left paragraph it stands left of the text, as in Chromium and WebKit (table in the
/// decision `flat-line-edges`). The retained engine puts it right of the text.
fn has_spaces_of_its_own(flat: &FlatParagraph, text: &[u16], direction: u8) -> bool {
    let starts = flat.cluster_starts();
    let at = |cluster: u32| {
        starts
            .get(cluster as usize)
            .map_or(text.len(), |at| *at as usize)
    };
    // Among them what breaks a line.
    let control = |unit: &&u16| matches!(**unit, 0x0a..=0x0d | 0x85 | 0x200e | 0x2028..=0x202e | 0x2066..=0x2069);
    let hangs = |line: &FlatLine| {
        let line = &text[at(line.cluster_start)..at(line.cluster_end)];
        let last = line.iter().rev().find(|unit| !control(unit));
        matches!(last, Some(0x09 | 0x20 | 0x3000))
            || matches!(line.last(), Some(0x202a..=0x202e | 0x2066..=0x2069))
    };
    direction == 2 && !holds_right_to_left(text) && flat.lines().iter().any(hangs)
}

/// Whether a line ends where the retained engine draws its edges otherwise: it corrects them only
/// in left-to-right paragraphs, never a space that ends a line, and not where the letters change.
fn has_edges_of_its_own(flat: &FlatParagraph, cold: &Capture) -> bool {
    let theirs = u8_rows(cold, "cluster.flags");
    let width = cold
        .lane("cluster.flags")
        .map_or(1, |lane| lane.kind.width());
    let ends = cold.u32_rows("flow.fragment.cluster_end");
    let flags: Vec<u8> = flat.cluster_flags().collect();
    for (line, end) in flat.lines().iter().zip(ends) {
        let Some(last) = (line.cluster_end as usize).checked_sub(1) else {
            continue;
        };
        let corrected = flags[last] & CORRECTED == CORRECTED;
        let space = flags[last] & 1 << 4 != 0;
        let refused = theirs[last * width] & CORRECTED == 0;
        if corrected && (space || refused) || line.cluster_end != end {
            return corrected;
        }
    }
    false
}

/// Fields the flat test codec stores, four to a buffer, before the placement slot.
const FIELDS: usize = 16;
/// The field with a glyph's origin along the line, from its segment's.
const INLINE_ORIGIN: usize = 6;

/// The buffer of the stable glyph ids.
const STABLE_ID: usize = FIELDS / 4 + 1;

/// What a renderer that reads the buffers draws, record by record.
#[derive(Debug)]
struct Drawn {
    ids: Vec<u32>,
    /// Cluster id, glyph index, transform index and region id.
    others: Vec<[u32; 4]>,
    rows: Vec<[u32; FIELDS]>,
    placements: Vec<[f32; 2]>,
}

/// Which ids the drawn glyphs have, in the flat paragraph and in a retained engine that is given
/// the same edits. The numbers differ; which glyphs keep theirs must not.
///
/// The retained engine counts the glyphs of a cluster in visual order. In right-to-left text its
/// ids therefore change places when a cluster gains a mark. Flat counts in text order, so there
/// only the clusters are compared: how many of its ids each kept, and from where. That number
/// depends on the order too where some glyphs of a cluster are not drawn, so those are left out.
struct Identities {
    session: Session,
    edits: Vec<TextEdit>,
    /// What the glyphs drawn last had: flat's id, the retained one, and their cluster.
    drawn: Vec<(u32, u32, u32)>,
    /// The clusters that had every glyph drawn.
    whole: BTreeSet<u32>,
    /// Whether that text was left to right throughout.
    plain: bool,
}

/// What one step's ids showed.
#[derive(Default)]
struct Followed {
    /// Glyphs that kept their id in flat alone.
    alone: usize,
    /// Glyphs of a cluster whose ids changed places in the retained engine.
    traded: usize,
    /// Glyphs whose cluster was compared.
    compared: usize,
}

impl Identities {
    fn new(session: Session) -> Self {
        Self {
            session,
            edits: Vec::new(),
            drawn: Vec::new(),
            whole: BTreeSet::new(),
            plain: true,
        }
    }

    fn follow(
        &mut self,
        flat: &[u32],
        model: &Model,
        cold: &Capture,
    ) -> Result<Option<Followed>, String> {
        let output = self.session.step(model, &self.edits, Route::FULL)?;
        self.edits.clear();
        let live = capture(&self.session, &output)?;
        // The width of its ink stands for the glyph. The retained engine still gets a few edits in
        // Amiri wrong, and there is nothing to follow until the next text it is given anew.
        let differs = ["gather.glyph.semantic_id", "gather.f32.02"]
            .iter()
            .any(|lane| live.u32_rows(lane) != cold.u32_rows(lane));
        if differs {
            return Ok(None);
        }
        let drawn: Vec<(u32, u32, u32)> = live
            .u32_rows("gather.glyph.stable_id")
            .into_iter()
            .zip(live.u32_rows("gather.glyph.semantic_id"))
            .zip(flat)
            .map(|((id, cluster), flat)| (*flat, id, cluster))
            .collect();
        let of_flat: BTreeMap<u32, (u32, u32)> = self
            .drawn
            .iter()
            .map(|row| (row.0, (row.1, row.2)))
            .collect();
        let of_retained: BTreeMap<u32, u32> = self.drawn.iter().map(|row| (row.1, row.2)).collect();
        let plain = !model
            .spans
            .iter()
            .any(|span| span.style.direction.is_some())
            && model.root.direction == 1
            && !holds_right_to_left(&model.text);
        let mut rows: BTreeMap<u32, u32> = BTreeMap::new();
        for (_, _, cluster) in &drawn {
            *rows.entry(*cluster).or_default() += 1;
        }
        let whole: BTreeSet<u32> = live
            .u32_rows("cluster.text_start")
            .into_iter()
            .zip(live.u32_rows("cluster.glyph_count"))
            .filter(|(cluster, count)| rows.get(cluster) == Some(count))
            .map(|(cluster, _)| cluster)
            .collect();
        let mut followed = Followed::default();
        // The clusters the ids of each cluster were in, for both engines.
        let mut kept: BTreeMap<u32, [Vec<u32>; 2]> = BTreeMap::new();
        for (at, (flat, id, cluster)) in drawn.iter().enumerate() {
            let (was, held) = (of_flat.get(flat), of_retained.get(id));
            if let (Some((was, _)), Some(_)) = (was, held)
                && was != id
            {
                followed.traded += 1;
                if plain && self.plain {
                    return Err(format!("glyph {at}: flat {flat} was {was}, retained {id}"));
                }
            }
            if whole.contains(cluster) {
                followed.compared += 1;
                let [ours, theirs] = kept.entry(*cluster).or_default();
                ours.extend(was.map(|(_, cluster)| *cluster));
                theirs.extend(held.filter(|was| self.whole.contains(was)));
            }
        }
        for (cluster, [ours, theirs]) in &mut kept {
            ours.sort_unstable();
            theirs.sort_unstable();
            let mut rest = ours.iter();
            if !theirs.iter().all(|was| rest.any(|ours| ours == was)) {
                return Err(format!(
                    "cluster {cluster}: ids from {ours:?}, retained {theirs:?}"
                ));
            }
            followed.alone += ours.len() - theirs.len();
        }
        let ids: BTreeSet<u32> = flat.iter().copied().collect();
        if ids.len() != flat.len() {
            return Err("two glyphs have one id".into());
        }
        self.drawn = drawn;
        self.whole = whole;
        self.plain = plain;
        Ok(Some(followed))
    }
}

/// Ids follow the edits, so they are no part of what is drawn.
impl PartialEq for Drawn {
    fn eq(&self, other: &Self) -> bool {
        (&self.rows, &self.placements) == (&other.rows, &other.placements)
    }
}

impl Drawn {
    fn of(flat: &FlatParagraph) -> Result<Self, String> {
        // Each row is one program's, and the others' are zero there.
        let words = |buffer: usize| -> Result<Vec<u32>, String> {
            let stride = if (FIELDS / 4..=STABLE_ID).contains(&buffer) {
                1
            } else {
                4
            };
            let mut all = vec![0; flat.record_capacity() as usize * stride];
            for table in flat.tables() {
                let words = table.buffers[buffer].chunks_exact(4);
                for (row, (all, words)) in all
                    .chunks_exact_mut(stride)
                    .zip(words.collect::<Vec<_>>().chunks_exact(stride))
                    .enumerate()
                {
                    for (all, word) in all.iter_mut().zip(words) {
                        let word = u32::from_le_bytes((*word).try_into().unwrap());
                        if word != 0 && *all != 0 {
                            return Err(format!("two programs wrote row {row}"));
                        }
                        *all |= word;
                    }
                }
            }
            Ok(all)
        };
        let lanes = (0..=FIELDS / 4).map(words).collect::<Result<Vec<_>, _>>()?;
        let mut drawn = Self {
            ids: Vec::new(),
            others: Vec::new(),
            rows: Vec::new(),
            placements: Vec::new(),
        };
        let ids = words(STABLE_ID)?;
        let others = words(STABLE_ID + 1)?;
        let mut next = 0;
        let empty = |records: std::ops::Range<usize>| {
            records.into_iter().all(|record| {
                (0..FIELDS).all(|field| lanes[field / 4][record * 4 + field % 4] == 0)
                    && lanes[FIELDS / 4][record] == 0
                    && ids[record] == 0
                    && others[record * 4..][..4] == [0; 4]
            })
        };
        for record in flat.drawn_records() {
            let record = record as usize;
            if record < next {
                return Err(format!("record {record} is drawn out of order"));
            }
            if !empty(next..record) {
                return Err(format!("slack before record {record} is not zero"));
            }
            next = record + 1;
            if ids[record] == 0 {
                return Err(format!("record {record} has no id"));
            }
            drawn.ids.push(ids[record]);
            let mut other: [u32; 4] = std::array::from_fn(|at| others[record * 4 + at]);
            other[1] += flat.glyph_bases()[lanes[FIELDS / 4][record] as usize];
            drawn.others.push(other);
            drawn.rows.push(std::array::from_fn(|field| {
                lanes[field / 4][record * 4 + field % 4]
            }));
            let slot = lanes[FIELDS / 4][record] as usize;
            drawn.placements.push(flat.placements()[slot]);
        }
        // A last segment without records can leave slack before it, which is drawn as nothing.
        if next > flat.record_count() as usize {
            return Err(format!("{next} records, {} counted", flat.record_count()));
        }
        if !empty(next..flat.record_capacity() as usize) {
            return Err("the records past the last are not zero".into());
        }
        Ok(drawn)
    }
}

/// A renderer that is sent the publications of one paragraph, some of them of several edits, and
/// one that is only ever sent a checkpoint.
#[derive(Default)]
struct Renderer {
    publisher: FlatPublisher,
    host: HostBuffers,
    /// The draws after the last edit, by the ids that let a renderer keep its own.
    draws: Vec<FlatDraw>,
}

impl Renderer {
    fn read(
        &mut self,
        flat: &mut FlatParagraph,
        own: &mut Session,
        step: u64,
    ) -> Result<(), String> {
        let [under, over] = flat.decoration_layers();
        self.keeps_ids(flat.draws(), &[&under.draws[..], &over.draws].concat())?;
        if step % 5 == 3 {
            return Ok(());
        }
        let context = own.flat_context().unwrap();
        let mut first = FlatPublisher::default();
        first
            .publish(&context, &mut [(0, &mut *flat)], &[0], None, true, false)
            .map_err(|error| format!("checkpoint: {error:?}"))?;
        let mut fresh = HostBuffers::default();
        fresh.receive(&first)?;
        self.publisher
            .publish(
                &context,
                &mut [(0, &mut *flat)],
                &[0],
                None,
                step % 40 == 39,
                false,
            )
            .map_err(|error| format!("publish: {error:?}"))?;
        self.host.receive(&self.publisher)?;
        self.publisher.published();
        flat.clear_dirty();
        for host in [&self.host, &fresh] {
            holds(host, flat)?;
        }
        Ok(())
    }

    /// Whether the draws have ids of their own, and the ones an edit must keep. Looks after every
    /// edit: a draw that goes and comes back between two publications is another draw.
    fn keeps_ids(&mut self, draws: &[FlatDraw], lines: &[FlatDraw]) -> Result<(), String> {
        let mut ids = BTreeSet::new();
        for draw in draws.iter().chain(lines) {
            if draw.id == 0 || !ids.insert(draw.id) {
                return Err(format!("two draws are {}", draw.id));
            }
        }
        // One draw before and after is the same draw, whatever was typed, unless it draws with
        // something else.
        if let ([before], [after]) = (&*self.draws, draws)
            && (before.resource, before.material) == (after.resource, after.material)
            && before.id != after.id
        {
            return Err("the only draw has another id".into());
        }
        self.draws = draws.to_vec();
        Ok(())
    }
}

/// Whether the host draws the paragraph's decorations around its glyphs, from rows that hold them.
fn holds_decorations(host: &HostBuffers, flat: &FlatParagraph) -> Result<(), String> {
    let layers: Vec<u32> = host.draws().iter().map(|draw| draw.depth_key).collect();
    if !layers.is_sorted() {
        return Err(format!("layers {layers:?}"));
    }
    for (layer, own) in [0, 2].into_iter().zip(flat.decoration_layers()) {
        let Some(table) = &own.table else {
            continue;
        };
        let (rows, draws) = (&own.rows, &own.draws);
        let dead = table
            .buffers
            .iter()
            .flat_map(|buffer| &buffer[rows.len() * 16..]);
        if dead.copied().any(|byte| byte != 0) {
            return Err(format!("layer {layer} holds more than {}", rows.len()));
        }
        for (at, row) in rows.iter().enumerate() {
            let held = table
                .buffers
                .iter()
                .flat_map(|buffer| &buffer[at * 16..][..16]);
            let last = [0].iter().chain(&row.u32s);
            let lanes = row
                .f32s
                .iter()
                .chain(last)
                .flat_map(|lane| lane.to_le_bytes());
            if !held.copied().eq(lanes) {
                return Err(format!("decoration {at} is stored otherwise"));
            }
        }
        let mut next = 0;
        let sent = draws_of(host);
        let sent: Vec<_> = sent.filter(|(draw, _)| draw.depth_key == layer).collect();
        if sent.len() != draws.len() {
            return Err(format!("{} draws in layer {layer}", sent.len()));
        }
        for own in draws {
            if own.record_start != next {
                return Err(format!("no decoration draw begins at {next}"));
            }
            next = own.record_end();
        }
        // Those of a material paint together, where the first of them does.
        let mut painted: Vec<_> = draws.iter().collect();
        painted.sort_by_key(|own| draws.iter().position(|one| one.material == own.material));
        for ((draw, primitive), own) in sent.into_iter().zip(painted) {
            let drawn = own.record_start..own.record_end();
            if (own.id, own.material, 2, 0)
                != (
                    draw.id,
                    draw.material_id,
                    primitive.kind,
                    draw.resource_count,
                )
                || (primitive.record_index, primitive.record_count)
                    != (own.record_start, own.record_count)
            {
                return Err(format!("another decoration draw than {own:?}"));
            }
            let bound = &host.bindings()[draw.buffer_start as usize..][..table.buffers.len()];
            let bytes = drawn.start as usize * 16..drawn.end as usize * 16;
            if bound.iter().zip(&table.buffers).any(|(bound, own)| {
                let held = host.iter().find(|(id, _)| *id == bound.id);
                held.is_none_or(|(_, held)| held[bytes.clone()] != own[bytes.clone()])
            }) {
                return Err(format!("{own:?} reads other rows"));
            }
            let rows = &rows[drawn.start as usize..drawn.end as usize];
            if rows.iter().any(|row| {
                row.material != own.material || (row.u32s[3] & 0xff == 4) != (layer == 2)
            }) {
                return Err(format!("{own:?} holds something else"));
            }
            let bounds = [
                (primitive.inline_start, primitive.inline_extent),
                (primitive.block_start, primitive.block_extent),
            ];
            for (axis, (start, extent)) in bounds.into_iter().enumerate() {
                let rounding = start.abs().max(extent) * f32::EPSILON;
                if rows.iter().any(|row| {
                    let [from, long] = [axis, axis + 2].map(|lane| f32::from_bits(row.f32s[lane]));
                    from < start || from + long > start + extent + rounding
                }) {
                    return Err(format!("decoration bounds {bounds:?}"));
                }
            }
        }
        if next as usize != rows.len() {
            return Err(format!("{next} of {} decorations drawn", rows.len()));
        }
    }
    Ok(())
}

/// Whether `host` holds the paragraph's buffers and draws, and bounds that fit what is drawn.
fn holds(host: &HostBuffers, flat: &FlatParagraph) -> Result<(), String> {
    let held: BTreeMap<u32, &[u8]> = host.iter().collect();
    let mut buffers: Vec<_> = flat
        .tables()
        .iter()
        .chain(
            flat.decoration_layers()
                .iter()
                .flat_map(|layer| &layer.table),
        )
        .flat_map(|table| &table.buffers)
        .collect();
    holds_decorations(host, flat)?;
    if flat.draws().is_empty() && host.draws().is_empty() {
        return Ok(());
    }
    if host.bindings().len() != buffers.len() {
        return Err(format!("{} buffers bound", host.bindings().len()));
    }
    // And the placements.
    if host.buffer_count() != buffers.len() + 1 {
        return Err(format!("{} buffers held", host.buffer_count()));
    }
    // Bound in the order that the programs and layers were first drawn.
    for (at, binding) in host.bindings().iter().enumerate() {
        let own = |buffer: &&Vec<u8>| held.get(&binding.id) == Some(&buffer.as_slice());
        if let Some(own) = buffers[at..].iter().position(own) {
            buffers.swap(at, at + own);
        } else {
            return Err(format!(
                "a renderer holds other records in buffer {}",
                binding.id
            ));
        }
    }
    let placements: Vec<[f32; 4]> = held
        .iter()
        .filter(|(id, _)| host.bindings().iter().all(|binding| binding.id != **id))
        .flat_map(|(_, bytes)| bytes.chunks_exact(16))
        .map(|row| {
            std::array::from_fn(|at| f32::from_le_bytes(row[at * 4..][..4].try_into().unwrap()))
        })
        .collect();
    for (row, (placement, base)) in flat.placements().iter().zip(flat.glyph_bases()).enumerate() {
        if placements.get(row) != Some(&[placement[0], placement[1], *base as f32, 0.0]) {
            return Err(format!("a renderer holds another placement {row}"));
        }
    }
    let word =
        |buffer: &[u8], at: usize| u32::from_le_bytes(buffer[at * 4..][..4].try_into().unwrap());
    let drawn: BTreeSet<u32> = flat.drawn_records().collect();
    let mut left = drawn.clone();
    if host.draws().len() != host.primitives().len() {
        return Err(format!("{} draws", host.draws().len()));
    }
    let glyphs = draws_of(host);
    for (draw, primitive) in glyphs.filter(|(draw, _)| draw.depth_key == 1) {
        let rows = primitive.record_index..primitive.record_index + primitive.record_count;
        // One draw goes on over what another program draws, whose rows are zeros in its buffers.
        let own = flat.draws().iter().filter(|own| {
            (own.technique, own.program_variant) == (primitive.technique_id, draw.program_variant)
                && own.record_start < rows.end
                && own.record_end() > rows.start
        });
        let own: Vec<&FlatDraw> = own.collect();
        if own.is_empty()
            || own.iter().any(|own| {
                (own.material, own.resource.id) != (draw.material_id, primitive.resource_id)
                    || own.record_start < rows.start
                    || own.record_end() > rows.end
            })
        {
            return Err("a draw reads something else".into());
        }
        let first = host.bindings()[draw.buffer_start as usize..].as_ptr();
        let first = (first as usize - host.bindings().as_ptr() as usize)
            / std::mem::size_of_val(&host.bindings()[0]);
        let mut ink = [
            f32::INFINITY,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NEG_INFINITY,
        ];
        let records = own.iter();
        for record in records.flat_map(|own| drawn.range(own.record_start..own.record_end())) {
            if !left.remove(record) {
                return Err(format!("two draws hold record {record}"));
            }
            let record = *record as usize;
            let slot = word(buffers[first + FIELDS / 4], record) as usize;
            let at = flat.placements()[slot];
            let row: [f32; 4] = std::array::from_fn(|field| {
                f32::from_bits(word(buffers[first], record * 4 + field))
            });
            for axis in 0..2 {
                ink[axis] = ink[axis].min(at[axis] + row[axis]);
                ink[axis + 2] = ink[axis + 2].max(at[axis] + (row[axis] + row[axis + 2]));
            }
        }
        let bounds = [
            primitive.inline_start,
            primitive.block_start,
            primitive.inline_extent,
            primitive.block_extent,
        ];
        let exact = [ink[0], ink[1], ink[2] - ink[0], ink[3] - ink[1]];
        let alone = flat.draws().len() == 1;
        // A plan has a start and an extent, each rounded. Their sum can miss the far edge by the
        // rounding of the larger of them, which can be much more than that of the edge.
        let covers = (0..2).all(|axis| {
            let (start, extent) = (bounds[axis], bounds[axis + 2]);
            let rounding = start.abs().max(extent) * f32::EPSILON;
            start <= ink[axis] && start + extent >= ink[axis + 2] - rounding
        });
        if !covers || alone && bounds != exact {
            return Err(format!("bounds {bounds:?} of ink {exact:?}"));
        }
    }
    if let Some(record) = left.first() {
        return Err(format!("no draw holds record {record}"));
    }
    Ok(())
}

/// A character that is one unit and one cluster.
fn is_plain(unit: u16) -> bool {
    matches!(unit, 0x61..=0x7a | 0x3040..=0x30ff | 0x4e00..=0x9fff)
}

fn setting(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
}

#[test]
fn seeded_edits_equal_a_cold_layout() {
    edits_equal_a_cold_layout(CASES, false, 0);
}

/// The same with nested spans, which come, go and change between the edits.
#[test]
fn seeded_styled_edits_equal_a_cold_layout() {
    edits_equal_a_cold_layout(CASES, true, 0);
}

/// The same where kerning comes from a legacy `kern` table.
#[test]
fn seeded_kern_table_edits_equal_a_cold_layout() {
    edits_equal_a_cold_layout(KERN_TABLE, false, 0);
    edits_equal_a_cold_layout(KERN_TABLE, true, 0);
}

/// The same where the shaper turns runs around, and so reads the text beside a window elsewhere.
#[test]
fn seeded_edits_of_turned_text_equal_a_cold_layout() {
    edits_equal_a_cold_layout(TURNED, false, 0);
    edits_equal_a_cold_layout(TURNED, true, 0);
}

/// Text that needs several fonts, whose glyphs read several resources through two programs.
#[test]
fn seeded_fallback_edits_equal_a_cold_layout() {
    edits_equal_a_cold_layout(FALLBACK, false, 3);
}

/// The same with spans, some of which name another stack of the same fonts.
#[test]
fn seeded_styled_fallback_edits_equal_a_cold_layout() {
    edits_equal_a_cold_layout(FALLBACK, true, 3);
}

fn edits_equal_a_cold_layout(cases: &[Case], with_spans: bool, pages: u32) {
    let steps = setting("FLAT_STEPS", 120);
    let seed = setting("FLAT_SEED", 1);
    let mut failures = Vec::new();
    let trace = std::env::var_os("FLAT_TRACE").is_some();
    let only = std::env::var("FLAT_FONT").ok();
    for case in cases {
        let name = case.fonts.join("+");
        if only.as_ref().is_some_and(|only| *only != name) {
            continue;
        }
        let fetched = |key: &&str| font_spec(key).unwrap().root != FontRoot::Repository;
        if case.fonts.iter().any(fetched) && fetched_fonts().is_none() {
            println!("{name}: SKIPPED, GLYPH_ADVERSARIAL_FONTS is not set");
            continue;
        }
        let library = library(case.fonts);
        let backwards: Vec<&str> = case.fonts.iter().rev().copied().collect();
        let mut stacks: Vec<&[&str]> = vec![case.fonts];
        if with_spans && case.fonts.len() > 1 {
            stacks.push(&backwards);
        }
        let session = || Session::with_pages(&library, &stacks, pages).expect("session");
        for (round, length) in [30_usize, 400, 1500].into_iter().enumerate() {
            let mut rng = Rng::new(seed.wrapping_mul(1000) + round as u64);
            let mut text = Vec::new();
            while text.len() < length {
                text.extend(utf16(rng.pick(case.pieces).unwrap()));
            }
            let mut width = 300.0;
            let spacing = [(0.0, 0.0), (0.7, 3.1), (0.0, 0.0)][round];
            let direction = ((round as u64 + seed) % 3) as u8;
            let mut own = session();
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            let config = FlatConfig {
                font_stack: FIRST_STACK_HANDLE,
                font_size: FONT_SIZE,
                line_height: 1.2,
                letter_spacing: spacing.0,
                word_spacing: spacing.1,
                raster_pixel_ratio: 1.0,
                foreground_rgba: FOREGROUND,
                width,
                wrap: 2,
                direction,
                decorations: 0,
            };
            let mut flat = FlatParagraph::new(&mut own.flat_context().unwrap(), config).unwrap();
            let mut spans = Vec::<Span>::new();
            let mut identities = Identities::new(session());
            let mut renderer = Renderer::default();
            let mut valid = false;
            // The run is a function of its seed, so a step that hangs hangs every time.
            let (mut slowest, mut began) = ((Duration::ZERO, 0), Instant::now());
            for step in 0..steps {
                slowest = slowest.max((began.elapsed(), step.saturating_sub(1)));
                began = Instant::now();
                let mut action = String::from("set");
                if trace {
                    println!("{} {length} step {step} units {}", name, text.len());
                }
                let mut edit = None;
                let mut resized = false;
                if step == 0 {
                } else if with_spans && rng.chance(1, 3) {
                    let Some(change) = change_spans(&mut rng, &mut spans, &text, stacks.len())
                    else {
                        continue;
                    };
                    action = change;
                } else if rng.chance(1, 8) {
                    width = [120.0, 200.0, 300.0, 301.0, 640.0][rng.below(5)];
                    action = format!("resize {width}");
                    resized = true;
                } else {
                    let boundary = |text: &[u16], mut at: usize| {
                        while at > 0 && at < text.len() && (0xdc00..0xe000).contains(&text[at]) {
                            at -= 1;
                        }
                        at
                    };
                    let start = if rng.chance(1, 6) {
                        text.len()
                    } else {
                        boundary(&text, rng.below(text.len() + 1))
                    };
                    let most = if rng.chance(1, 10) { 80 } else { 4 };
                    let end = if rng.chance(1, 2) {
                        boundary(&text, (start + rng.below(most)).min(text.len())).max(start)
                    } else {
                        start
                    };
                    let mut insert = Vec::new();
                    for _ in 0..if rng.chance(1, 10) { 20 } else { rng.below(3) } {
                        insert.extend(utf16(rng.pick(case.pieces).unwrap()));
                    }
                    // As many characters as were there, which moves no later glyph.
                    if rng.chance(1, 4)
                        && start < end
                        && text[start..end].iter().all(|unit| is_plain(*unit))
                    {
                        insert = text[start..end].to_vec();
                        for unit in &mut insert {
                            let other = text[rng.below(text.len())];
                            if is_plain(other) && (other < 0x80) == (*unit < 0x80) {
                                *unit = other;
                            }
                        }
                    }
                    action = format!(
                        "replace {start}..{end} by {:?}",
                        String::from_utf16_lossy(&insert)
                    );
                    let made = TextEdit {
                        start: start as u32,
                        delete: (end - start) as u32,
                        insert,
                    };
                    made.apply(&mut text);
                    remap_spans(&mut spans, &made, &text);
                    identities.edits.push(made.clone());
                    edit = Some(made);
                }
                let mut fresh = session();
                let wanted = styled(model(&text, width, spacing, direction), &spans);
                let given_model = wanted.clone();
                let Ok(output) = fresh.step(&wanted, &[], Route::FULL) else {
                    // The retained engine refuses some text whose baseline shift is about its line
                    // height or more. Nothing but the shift may be the reason.
                    let mut level = wanted;
                    for span in &mut level.spans {
                        span.style.baseline_shift = None;
                    }
                    let mut fresh = session();
                    fresh.step(&level, &[], Route::FULL).expect("cold");
                    valid = false;
                    identities = Identities::new(session());
                    *counts
                        .entry("retained engine refuses a shift".into())
                        .or_default() += 1;
                    continue;
                };
                let cold = capture(&fresh, &output).expect("capture");
                let styles = fresh.flat_styles().unwrap();
                let mut context = own.flat_context().unwrap();
                let given = with_spans.then_some(&styles);
                let whole = given.cloned().unwrap_or(config.styles(text.len()));
                let result = if resized && valid {
                    flat.resize(&mut context, width)
                } else if step == 0 || !valid {
                    // The width of an invalid paragraph still has to follow.
                    let _ = flat.resize(&mut context, width);
                    set_whole(&mut flat, &mut context, &text, whole.clone())
                } else if let Some(edit) = &edit {
                    flat.update(
                        &mut context,
                        edit.start as usize,
                        edit.delete as usize,
                        &edit.insert,
                        given.cloned(),
                    )
                } else {
                    flat.update(&mut context, 0, 0, &[], Some(styles.clone()))
                };
                match result {
                    Ok(()) => valid = true,
                    Err(error) => {
                        failures.push(format!("{} {length} step {step} {action}: {error:?}", name));
                        break;
                    }
                }
                if let Err(error) = renderer.read(&mut flat, &mut own, step) {
                    failures.push(format!("{} {length} step {step} {action}: {error}", name));
                    break;
                }
                let set = {
                    let mut context = own.flat_context().unwrap();
                    let config = FlatConfig { width, ..config };
                    let mut set = FlatParagraph::new(&mut context, config).unwrap();
                    set_whole(&mut set, &mut context, &text, whole.clone()).map(|()| set)
                };
                let mut own_edges = has_edges_of_its_own(&flat, &cold)
                    || has_spaces_of_its_own(&flat, &text, direction)
                    || spacing.0 != 0.0 && has_a_ligature_at_an_edge(&flat, &cold);
                let mut compared = if own_edges {
                    Ok(())
                } else {
                    compare(&mut flat, &cold).and_then(|()| compare_draws(&flat, &cold))
                };
                // The retained engine ends a line's edge where only the paragraph's rules let it:
                // it draws a dash that starts a line as after the capital before it.
                if compared.is_err() && direction != 2 {
                    let mut context = own.flat_context().unwrap();
                    let mut alone = |line: Range<usize>| {
                        // Wide enough that no word is broken again.
                        let config = FlatConfig {
                            width: 4096.0,
                            ..config
                        };
                        let mut alone = FlatParagraph::new(&mut context, config).unwrap();
                        let (from, to) = (line.start as u32, line.end as u32);
                        let mut spans = spans.clone();
                        // Of two that are cut to the same range the inner one needs the later id.
                        spans.sort_by_key(|span| (span.start, core::cmp::Reverse(span.end)));
                        for (at, span) in spans.iter_mut().enumerate() {
                            span.id = 2 + at as u32;
                        }
                        spans.retain_mut(|span| {
                            span.start = span.start.max(from) - from;
                            span.end = span.end.min(to).saturating_sub(from);
                            span.start < span.end
                        });
                        let line = &text[line];
                        let mut session = session();
                        let model = styled(model(line, width, spacing, direction), &spans);
                        session.step(&model, &[], Route::FULL).expect("a line");
                        let styles = with_spans.then(|| session.flat_styles().unwrap());
                        let styles = styles.unwrap_or(config.styles(line.len()));
                        set_whole(&mut alone, &mut context, line, styles).unwrap();
                        drawn_lines(&alone).concat()
                    };
                    // A span's own height sets its glyphs apart from the others of the line.
                    let lines = drawn_lines(&flat).concat();
                    let starts = flat.cluster_starts();
                    let at = |cluster: u32| {
                        starts
                            .get(cluster as usize)
                            .map_or(text.len(), |at| *at as usize)
                    };
                    let mut drawn = 0;
                    let other = flat.lines().iter().find_map(|line| {
                        let line = at(line.cluster_start)..at(line.cluster_end);
                        let alone = alone(line.clone());
                        let end = drawn + alone.len();
                        let own = lines.get(core::mem::replace(&mut drawn, end)..end)?;
                        (!same_line(own, &alone)).then(|| String::from_utf16_lossy(&text[line]))
                    });
                    match other {
                        None if drawn == lines.len() => {
                            own_edges = true;
                            compared = Ok(());
                        }
                        other => {
                            compared = compared
                                .map_err(|error| format!("{error}; not as alone: {other:?}"));
                        }
                    }
                }
                let compared = compared.and_then(|()| {
                    let set = set
                        .as_ref()
                        .map_err(|error| format!("set at once: {error:?}"))?;
                    if decoration_rows(&flat) != decoration_rows(&set) {
                        return Err("other decorations than of a cold set".into());
                    }
                    let (edited, set) = (Drawn::of(&flat)?, Drawn::of(set)?);
                    let differs = |row: &usize| {
                        edited.rows.get(*row) != set.rows.get(*row)
                            || edited.placements.get(*row) != set.placements.get(*row)
                    };
                    if let Some(row) = (0..edited.rows.len().max(set.rows.len())).find(differs) {
                        let of = |drawn: &Drawn| {
                            let floats = drawn.rows.get(row).map(|row| row.map(f32::from_bits));
                            format!("{floats:?} at {:?}", drawn.placements.get(row))
                        };
                        return Err(format!(
                            "record {row} is not the bits of a cold set: {}, set {}",
                            of(&edited),
                            of(&set)
                        ));
                    }
                    Ok(())
                });
                if let Err(error) = compared {
                    // Whether a flat paragraph set at once has the same difference.
                    let config = FlatConfig { width, ..config };
                    let mut context = own.flat_context().unwrap();
                    let mut again = FlatParagraph::new(&mut context, config).unwrap();
                    set_whole(&mut again, &mut context, &text, whole.clone()).unwrap();
                    let whole = compare(&mut again, &cold);
                    let tail = String::from_utf16_lossy(&text[text.len().saturating_sub(12)..]);
                    let around = edit.as_ref().map_or(0, |edit| edit.start as usize);
                    let around = around.saturating_sub(24)..(around + 24).min(text.len());
                    let near: Vec<_> = spans
                        .iter()
                        .filter(|span| {
                            (span.start as usize) < around.end && span.end as usize > around.start
                        })
                        .collect();
                    let error = format!(
                        "{error}; set at once: {whole:?}; text ends {tail:?}; units {around:?} {:?}, spans {near:?}",
                        String::from_utf16_lossy(&text[around.clone()])
                    );
                    failures.push(format!("{} {length} step {step} {action}: {error}", name));
                    break;
                }
                if own_edges {
                    identities = Identities::new(session());
                    *counts
                        .entry("lines with edges of their own".into())
                        .or_default() += 1;
                    continue;
                }
                match identities.follow(&Drawn::of(&flat).unwrap().ids, &given_model, &cold) {
                    Ok(None) => {
                        *counts
                            .entry("Edited retained engines that differ from a cold one".into())
                            .or_default() += 1;
                        identities = Identities::new(session());
                    }
                    Ok(Some(followed)) => {
                        for (name, count) in [
                            ("Ids compared", followed.compared),
                            ("Ids kept by flat alone", followed.alone),
                            (
                                "Ids that traded places in the retained engine",
                                followed.traded,
                            ),
                        ] {
                            if count != 0 {
                                *counts.entry(name.into()).or_default() += count;
                            }
                        }
                    }
                    Err(error) if error.starts_with("prepare") => {
                        println!(
                            "{name} {length} step {step} {action}: the retained engine: {error}"
                        );
                        *counts
                            .entry("retained engine refuses an edit".into())
                            .or_default() += 1;
                        identities = Identities::new(session());
                    }
                    Err(error) => {
                        failures.push(format!("{} {length} step {step} {action}: {error}", name));
                        break;
                    }
                }
                *counts
                    .entry(if step == 0 {
                        "cold".into()
                    } else {
                        "equal".into()
                    })
                    .or_default() += 1;
            }
            println!(
                "{:<15} {length:>5} units{}: {counts:?}, slowest step {} took {:?}",
                name,
                if with_spans { ", styled" } else { "" },
                slowest.1,
                slowest.0
            );
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

/// A letter keeps its id when a mark is typed on it or taken away, in either direction. Text
/// before it does not matter, and a letter typed over gives its id up.
fn plain_config(width: f32) -> FlatConfig {
    FlatConfig {
        font_stack: FIRST_STACK_HANDLE,
        font_size: FONT_SIZE,
        line_height: 1.2,
        letter_spacing: 0.0,
        word_spacing: 0.0,
        raster_pixel_ratio: 1.0,
        foreground_rgba: FOREGROUND,
        width,
        wrap: 2,
        direction: 0,
        decorations: 0,
    }
}

/// A draw is as long as its text, past what 16 bits count, and keeps its id.
#[test]
fn a_long_text_is_one_draw() {
    let library = library(&["inter"]);
    let mut own = Session::with_pages(&library, &[&["inter"]], 1).expect("session");
    let mut paragraph =
        FlatParagraph::new(&mut own.flat_context().unwrap(), plain_config(2000.0)).unwrap();
    let mut renderer = Renderer::default();
    let text = utf16(&"lorem ipsum ".repeat(9000));
    paragraph
        .set_text(&mut own.flat_context().unwrap(), &text)
        .unwrap();
    renderer.read(&mut paragraph, &mut own, 0).unwrap();
    assert_eq!(paragraph.draws().len(), 1);
    let before = renderer.host.draws().to_vec();
    assert_eq!(before.len(), 1);
    assert_eq!(
        renderer.host.primitives()[0].record_count,
        paragraph.record_count()
    );
    assert!(paragraph.record_count() > 1 << 16);
    paragraph
        .replace(
            &mut own.flat_context().unwrap(),
            50_000,
            0,
            &utf16("dolor "),
        )
        .unwrap();
    renderer.read(&mut paragraph, &mut own, 1).unwrap();
    assert_eq!(before, renderer.host.draws());
}

/// The host's own words for a paragraph are in every record and draw, and change alone.
#[test]
fn an_owner_is_in_every_record() {
    let library = library(&["inter"]);
    let mut own = Session::with_pages(&library, &[&["inter"]], 1).expect("session");
    let mut paragraph =
        FlatParagraph::new(&mut own.flat_context().unwrap(), plain_config(200.0)).unwrap();
    let mut renderer = Renderer::default();
    let context = &mut own.flat_context().unwrap();
    let text = utf16(&"lorem ipsum ".repeat(40));
    paragraph.set_text(context, &text).unwrap();
    renderer.read(&mut paragraph, &mut own, 0).unwrap();
    let before = Drawn::of(&paragraph).unwrap();
    let owner = FlatOwner {
        paragraph_id: 6,
        transform_index: 7,
        region_id: 8,
        flow_thread_id: 9,
        clip_id: 10,
        slot_base: 0,
    };
    let context = &mut own.flat_context().unwrap();
    paragraph.set_owner(context, owner).unwrap();
    paragraph.replace(context, 3, 0, &utf16("a")).unwrap();
    paragraph.replace(context, 3, 1, &[]).unwrap();
    renderer.read(&mut paragraph, &mut own, 1).unwrap();
    let after = Drawn::of(&paragraph).unwrap();
    assert_eq!(before, after);
    assert_eq!(before.ids, after.ids);
    for (before, after) in before.others.iter().zip(&after.others) {
        assert_eq!([before[0], before[1], 7, 8], *after);
    }
    assert!(renderer.host.draws().iter().all(|draw| draw.clip_id == 10));
}

/// Text that outgrows its buffers and shrinks back before it is published leaves the draws as they
/// were and the buffers new.
#[test]
fn grown_buffers_are_named_under_the_same_draws() {
    let library = library(&["inter"]);
    let mut own = Session::with_pages(&library, &[&["inter"]], 1).expect("session");
    let mut paragraph =
        FlatParagraph::new(&mut own.flat_context().unwrap(), plain_config(2000.0)).unwrap();
    let mut renderer = Renderer::default();
    let context = &mut own.flat_context().unwrap();
    let text = utf16(&"lorem ipsum ".repeat(9));
    paragraph.set_text(context, &text).unwrap();
    renderer.read(&mut paragraph, &mut own, 0).unwrap();
    let (draws, capacity) = (paragraph.draws().to_vec(), paragraph.record_capacity());
    let context = &mut own.flat_context().unwrap();
    // One long word, so that the placements have room for it and only the records grow.
    let slots = paragraph.placements().len();
    let more = utf16(&"m".repeat(200));
    paragraph.replace(context, text.len(), 0, &more).unwrap();
    paragraph
        .replace(context, text.len(), more.len(), &[])
        .unwrap();
    assert_eq!(draws, paragraph.draws());
    assert!(capacity < paragraph.record_capacity());
    assert!(paragraph.placements().len() <= slots.next_power_of_two());
    renderer.read(&mut paragraph, &mut own, 1).unwrap();
}

/// Text set as a whole, which a change of the paragraph's direction also does, is drawn by the draws
/// there were.
#[test]
fn text_set_again_keeps_its_draws() {
    let library = library(&["inter"]);
    let mut own = Session::with_pages(&library, &[&["inter"]], 1).expect("session");
    let context = &mut own.flat_context().unwrap();
    let mut paragraph = FlatParagraph::new(context, plain_config(200.0)).unwrap();
    paragraph.set_text(context, &utf16("lorem ipsum")).unwrap();
    let before = paragraph.draws()[0].id;
    paragraph.set_text(context, &utf16("dolor")).unwrap();
    let [draw] = paragraph.draws() else {
        panic!("{:?}", paragraph.draws());
    };
    assert_eq!((draw.id, draw.record_count), (before, 5));
    paragraph.set_text(context, &[]).unwrap();
    assert!(paragraph.draws().is_empty());
}

/// Inter raises the brackets around capitals, so an edit there reaches a dozen letters and no more.
#[test]
fn an_edit_at_a_bracket_shapes_no_more_than_its_rules_reach() {
    let body = "lorem ipsum dolor sit amet ".repeat(80);
    let text = utf16(&format!(
        "{body}see (ii) and the (GPL) of it, or (a) then {body}"
    ));
    let library = library(&["inter"]);
    let mut own = Session::with_pages(&library, &[&["inter"]], 1).expect("session");
    let context = &mut own.flat_context().unwrap();
    let mut paragraph = FlatParagraph::new(context, plain_config(600.0)).unwrap();
    paragraph.set_text(context, &text).unwrap();
    for at in body.len()..text.len() - body.len() {
        for piece in ["", "x", "A", "("] {
            let piece = utf16(piece);
            let removed = usize::from(piece.is_empty());
            let edits = [
                (removed, &piece[..]),
                (piece.len(), &text[at..at + removed]),
            ];
            for (removed, inserted) in edits {
                paragraph.replace(context, at, removed, inserted).unwrap();
                let shaped = paragraph.work().shaped_units;
                assert!(shaped < 300, "{shaped} units for an edit at {at}");
            }
        }
    }
}

/// Records move over by what an edit adds, not by a share of the text.
#[test]
fn a_word_moves_few_records() {
    const WORDS: [&str; 7] = ["of", "lines", "the", "paragraph", "is", "written", "again"];
    let mut seed = 7_u32;
    let mut body = String::new();
    while body.len() < 8000 {
        seed = seed.wrapping_mul(0x41c6_4e6d).wrapping_add(12345);
        body += WORDS[(seed >> 16) as usize % WORDS.len()];
        body.push(' ');
    }
    let text = utf16(&body);
    let library = library(&["inter"]);
    let mut own = Session::with_pages(&library, &[&["inter"]], 1).expect("session");
    let context = &mut own.flat_context().unwrap();
    let mut paragraph = FlatParagraph::new(context, plain_config(600.0)).unwrap();
    paragraph.set_text(context, &text).unwrap();
    let word = utf16("word ");
    let (mut written, mut edits) = (0, 0);
    for at in (0..text.len()).step_by(197) {
        for (removed, inserted) in [(0, &word[..]), (word.len(), &[])] {
            paragraph.replace(context, at, removed, inserted).unwrap();
            written += paragraph.work().gathered_records;
            edits += 1;
        }
    }
    assert!(written < 100 * edits, "{} records an edit", written / edits);
}

/// Every edit of one piece in every short text. The first font was made for this: in it a letter
/// with its tone mark and a sara am, shaped apart and put together, are not the two shaped as one,
/// and no flag says so (harfbuzz/harfbuzz#7041). In the second a virama ends a grapheme, and the
/// letter after it still changes the one before.
#[test]
fn signs_and_letters_after_a_virama_are_shaped_as_in_a_new_text() {
    let cases: [(&[u8], &[&str], &str); 3] = [
        (
            include_bytes!("fonts/SaraAm.ttf"),
            &["\u{e01}", "\u{e48}", "\u{e33}", "\u{e32}"],
            "\u{e01}\u{e48}\u{e33}",
        ),
        (
            include_bytes!("fonts/NotoSansTamil-Conjuncts.ttf"),
            &["\u{b95}", "\u{bcd}", "\u{bb7}", "\u{bbf}"],
            "\u{b95}\u{bcd}\u{bb7}",
        ),
        (
            include_bytes!("fonts/NotoSansTamil-Conjuncts.ttf"),
            &["\u{b95}\u{bcd}", "\u{bb7}", "\u{baa}", " "],
            "\u{baa}\u{b95}\u{bcd}\u{bb7}",
        ),
    ];
    for (font, pieces, whole) in cases {
        let mut library = FontLibrary::default();
        library.insert("made", font.to_vec()).unwrap();
        let mut own = Session::with_pages(&library, &[&["made"]], 1).expect("session");
        let context = &mut own.flat_context().unwrap();
        let set = |context: &mut FlatContext<'_>, text: &[u16], width: f32| {
            let config = FlatConfig {
                wrap: 3,
                ..plain_config(width)
            };
            let mut flat = FlatParagraph::new(context, config).unwrap();
            flat.set_text(context, text).unwrap();
            flat
        };
        let shape = |flat: &FlatParagraph| {
            (
                flat.glyph_ids().to_vec(),
                flat.cluster_starts().to_vec(),
                flat.cluster_advances().to_vec(),
            )
        };
        // The parts are not the whole, so a wrong seam shows.
        let whole = utf16(whole);
        let last = whole.len() - 1;
        let (all, first, sign) = (
            shape(&set(context, &whole, 2000.0)),
            shape(&set(context, &whole[..last], 2000.0)),
            shape(&set(context, &whole[last..], 2000.0)),
        );
        let sum = |advances: &[f64]| advances.iter().sum::<f64>();
        assert!(
            all.0 != [&first.0[..], &sign.0].concat()
                || sum(&all.2) != sum(&first.2) + sum(&sign.2),
            "{all:?}, {first:?} and {sign:?}"
        );

        let pieces: Vec<Vec<u16>> = pieces.iter().map(|piece| utf16(piece)).collect();
        for number in 0..pieces.len().pow(4) {
            let text: Vec<&[u16]> = (0..4)
                .map(|at| &pieces[number / pieces.len().pow(at) % pieces.len()][..])
                .collect();
            let width = [2000.0, 20.0][number % 2];
            for at in 0..=text.len() {
                // Put a piece in, or change one for another or for nothing.
                for (removed, inserted) in (0..2)
                    .flat_map(|removed| pieces.iter().map(move |piece| (removed, &piece[..])))
                    .chain([(1, &[][..])])
                    .filter(|(removed, _)| at + removed <= text.len())
                {
                    let mut flat = set(context, &text.concat(), width);
                    let (before, after) = (text[..at].concat(), text[at + removed..].concat());
                    let out = text[at..at + removed].concat().len();
                    let edited = [&before[..], inserted, &after[..]].concat();
                    let new = set(context, &edited, width);
                    flat.replace(context, before.len(), out, inserted).unwrap();
                    assert!(
                        shape(&flat) == shape(&new)
                            && flat.lines() == new.lines()
                            && Drawn::of(&flat).unwrap() == Drawn::of(&new).unwrap(),
                        "{text:x?}, {out} from {} to {inserted:x?}: {:?}, new {:?}",
                        before.len(),
                        shape(&flat),
                        shape(&new)
                    );
                }
            }
        }
    }
}

#[test]
fn a_letter_keeps_its_id_when_it_gains_a_mark() {
    for (font, letter, mark) in [("amiri", "\u{628}", "\u{64e}"), ("inter", "x", "\u{301}")] {
        let library = library(&[font]);
        let stack = [font];
        let stacks: [&[&str]; 1] = [&stack];
        let mut own = Session::new(&library, &stacks).expect("session");
        let mut context = own.flat_context().unwrap();
        let config = FlatConfig {
            font_stack: FIRST_STACK_HANDLE,
            font_size: FONT_SIZE,
            line_height: 1.2,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: FOREGROUND,
            width: 2000.0,
            wrap: 2,
            direction: 0,
            decorations: 0,
        };
        let mut paragraph = FlatParagraph::new(&mut context, config).unwrap();
        let ids = |paragraph: &FlatParagraph| -> BTreeSet<u32> {
            Drawn::of(paragraph).unwrap().ids.into_iter().collect()
        };
        paragraph.set_text(&mut context, &utf16(letter)).unwrap();
        let bare = ids(&paragraph);
        paragraph.replace(&mut context, 1, 0, &utf16(mark)).unwrap();
        let marked = ids(&paragraph);
        assert_eq!((bare.len(), marked.len()), (1, 2), "{font}");
        assert!(bare.is_subset(&marked), "{font}: a mark typed");
        paragraph.replace(&mut context, 0, 0, &utf16(" ")).unwrap();
        assert_eq!(ids(&paragraph), marked, "{font}: a space before");
        paragraph.replace(&mut context, 2, 1, &[]).unwrap();
        assert_eq!(ids(&paragraph), bare, "{font}: the mark deleted");
        paragraph.replace(&mut context, 1, 1, &utf16("-")).unwrap();
        assert!(ids(&paragraph).is_disjoint(&bare), "{font}: typed over");
        // A replacement of the same length keeps the characters that are the same in it.
        let word = |ends: &str| utf16(&format!("{ends}-{ends}"));
        paragraph.replace(&mut context, 1, 1, &word("a")).unwrap();
        let before = ids(&paragraph);
        paragraph.replace(&mut context, 1, 3, &word("b")).unwrap();
        let shared = before.intersection(&ids(&paragraph)).count();
        assert_eq!((before.len(), shared), (3, 1), "{font}: the hyphen between");
    }
}

#[test]
fn a_substitution_redraws_the_segment_around_it() {
    for (font, text, other) in [
        ("cjk-jp", "\u{5b57}\u{3042}\u{6f22}".repeat(20), "\u{30a2}"),
        ("cjk-jp", "\u{5b57}".repeat(60), "\u{30a2}"),
        ("cjk-jp", "\u{3042}".repeat(60), "\u{5b57}"),
        ("cjk-jp", "\u{6f22}".repeat(60), "\u{30a2}"),
        ("inter", "extraordinarily".repeat(3), "o"),
        ("fredoka", "extraordinarily".repeat(3), "o"),
    ] {
        let library = library(&[font]);
        let stack = [font];
        let stacks: [&[&str]; 1] = [&stack];
        let mut own = Session::new(&library, &stacks).expect("session");
        let mut context = own.flat_context().unwrap();
        let config = FlatConfig {
            font_stack: FIRST_STACK_HANDLE,
            font_size: FONT_SIZE,
            line_height: 1.2,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: FOREGROUND,
            width: 2000.0,
            wrap: 2,
            direction: 0,
            decorations: 0,
        };
        let other = utf16(other)[0];
        for at in 0..utf16(&text).len() {
            let mut units = utf16(&text);
            let mut edited = FlatParagraph::new(&mut context, config).unwrap();
            edited.set_text(&mut context, &units).unwrap();
            edited.replace(&mut context, at, 1, &[other]).unwrap();
            units[at] = other;
            let mut set = FlatParagraph::new(&mut context, config).unwrap();
            set.set_text(&mut context, &units).unwrap();
            assert!(
                Drawn::of(&edited).unwrap() == Drawn::of(&set).unwrap(),
                "{font}: unit {at}"
            );
        }
    }
}

/// UAX #9 by hand, for left-to-right words in a right-to-left paragraph. Their letters share one
/// run, at level 2, which reads left to right on each line. The space that ends a line and the
/// newline take the paragraph's level (rule L1), so they lie left of the letters, and the last
/// letter ends at the column's right edge.
#[test]
fn left_to_right_words_end_at_the_right_edge() {
    let library = library(&["fredoka"]);
    let stacks: [&[&str]; 1] = [&["fredoka"]];
    let mut own = Session::with_pages(&library, &stacks, 0).expect("session");
    let mut context = own.flat_context().unwrap();
    // Each drawn letter's origin, and its baseline.
    let mut set = |text: &str, font_size: f32, width: f32| -> Vec<[f32; 2]> {
        let config = FlatConfig {
            font_stack: FIRST_STACK_HANDLE,
            font_size,
            line_height: 1.0,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: FOREGROUND,
            width,
            wrap: 2,
            direction: 2,
            decorations: 0,
        };
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        flat.set_text(&mut context, &utf16(text)).unwrap();
        let drawn = Drawn::of(&flat).unwrap();
        let origins = drawn
            .rows
            .iter()
            .map(|row| f32::from_bits(row[INLINE_ORIGIN]));
        origins
            .zip(&drawn.placements)
            .map(|(x, [left, baseline])| [left + x, *baseline])
            .collect()
    };
    let near = |a: f32, b: f32| (a - b).abs() < 1e-3;

    // An A is 0.704 em wide: 11.264 at 16 px, which leaves 1.736 of 13. The space before the
    // second one reaches across the break, which is what makes the retained engine draw it twice.
    for text in ["A A", "A A\n", "A A\u{2028}"] {
        let drawn = set(text, 16.0, 13.0);
        assert_eq!(drawn.len(), 2, "{text:?}: {drawn:?}");
        assert!(
            drawn.iter().all(|[x, _]| near(*x, 1.736)),
            "{text:?}: {drawn:?}"
        );
        assert!(near(drawn[1][1] - drawn[0][1], 16.0), "{text:?}: {drawn:?}");
    }

    let text = "To Wa AV Yo ".repeat(12);
    let drawn = set(&format!("{}\n", text.trim_end()), 24.0, 120.0);
    assert_eq!(drawn.len(), 12 * 8, "each letter once");
    let mut lines = 0;
    for line in drawn.chunk_by(|a, b| a[1] == b[1]) {
        lines += 1;
        assert!(line.is_sorted_by(|a, b| a[0] < b[0]), "{line:?}");
        assert!(
            line[0][0] >= 0.0 && line[line.len() - 1][0] < 120.0,
            "{line:?}"
        );
    }
    assert!(lines > 1 && drawn.is_sorted_by(|a, b| a[1] <= b[1]));
}

/// A right-to-left paragraph whose text is left to right breaks where shaping reaches across, and
/// a newline, which alone has an odd level, does not change what its lines draw.
#[test]
fn corrected_edges_in_a_right_to_left_paragraph() {
    let library = library(&["fredoka"]);
    let stacks: [&[&str]; 1] = [&["fredoka"]];
    let mut own = Session::with_pages(&library, &stacks, 0).expect("session");
    let mut context = own.flat_context().unwrap();
    let config = FlatConfig {
        font_stack: FIRST_STACK_HANDLE,
        font_size: FONT_SIZE,
        line_height: 1.2,
        letter_spacing: 0.0,
        word_spacing: 0.0,
        raster_pixel_ratio: 1.0,
        foreground_rgba: FOREGROUND,
        width: 120.0,
        wrap: 2,
        direction: 2,
        decorations: 0,
    };
    let text = utf16(("To Wa AV Yo ".repeat(12)).trim_end());
    let mut set = |text: &[u16]| {
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        flat.set_text(&mut context, text).unwrap();
        flat
    };
    let (plain, broken) = (set(&text), set(&[&text[..], &[0x0a]].concat()));
    assert!(plain.cluster_flags().any(|flags| flags & (1 << 6) != 0));
    assert!(Drawn::of(&plain).unwrap() == Drawn::of(&broken).unwrap());
}

/// What a line draws: a glyph's row without its place, and where it starts.
type LineGlyph = ([u32; FIELDS], f32);
type LineGlyphs = Vec<LineGlyph>;

/// The lines of a paragraph that draw something.
fn drawn_lines(flat: &FlatParagraph) -> Vec<LineGlyphs> {
    let drawn = Drawn::of(flat).unwrap();
    let glyphs: Vec<_> = drawn.rows.iter().zip(&drawn.placements).collect();
    let lines = glyphs.chunk_by(|a, b| a.1[1] == b.1[1]);
    let glyph = |(row, [left, _]): &(&[u32; FIELDS], &[f32; 2])| {
        let mut shape = **row;
        (shape[0], shape[INLINE_ORIGIN]) = (0, 0);
        (shape, left + f32::from_bits(row[INLINE_ORIGIN]))
    };
    lines.map(|line| line.iter().map(glyph).collect()).collect()
}

fn same_line(line: &[LineGlyph], other: &[LineGlyph]) -> bool {
    let same = |(a, b): (&LineGlyph, &LineGlyph)| a.0 == b.0 && (a.1 - b.1).abs() < 1e-2;
    line.len() == other.len() && line.iter().zip(other).all(same)
}

/// A line draws what its text draws alone, whichever way it runs and wherever it is broken.
#[test]
fn a_line_is_drawn_as_its_text_alone() {
    const KERNED: &[&str] = &[
        "To ", "Wa", "AV ", "AVA", "fi", "ffi", "office ", "T", "y ", "  ", "(12) ", "a",
    ];
    // Signs that are raised beside capitals and digits.
    const RAISED: &[&str] = &["T—2/3 ", "1—a", "-T ", "a "];
    const JOINED: &[&str] = &[
        "\u{64a}\u{629} ",
        "\u{643}\u{62a}",
        "\u{644}\u{627}",
        "\u{628}\u{64e}\u{651}",
        "\u{627}\u{644}\u{644}\u{647} ",
        "\u{64a}\u{645}\u{643}\u{646} ",
        "\u{648}",
        "  ",
    ];
    // Broken before its last two letters, the word has a rule that looks two words ahead.
    const LOOKING_AHEAD: &[&str] = &["\u{627}\u{644}\u{644}\u{647} ", "\u{643}\u{62a}"];
    const CONJUNCTS: &[&str] = &[
        "\u{915}\u{94d}\u{937}",
        "\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} ",
        "\u{939}\u{93f}\u{928}\u{94d}\u{926}\u{940} ",
        "\u{915}",
        " ",
    ];
    // A line cut from an override is not under it when it is alone.
    let signs = &SIGNS[..SIGNS.len() - 1];
    let mut corrected = 0;
    for (font, pieces, direction) in [
        ("made-rules", RULES, 1),
        ("fredoka", KERNED, 1),
        ("fredoka", KERNED, 2),
        ("source-serif", KERNED, 1),
        ("inter", KERNED, 1),
        ("inter", signs, 2),
        ("inter", RAISED, 1),
        ("amiri", JOINED, 2),
        ("amiri", JOINED, 1),
        ("amiri", LOOKING_AHEAD, 2),
        ("devanagari", CONJUNCTS, 1),
    ] {
        let fetched = font_spec(font).unwrap().root == FontRoot::Adversarial;
        if fetched && fetched_fonts().is_none() {
            println!("{font}: SKIPPED, GLYPH_ADVERSARIAL_FONTS is not set");
            continue;
        }
        let library = library(&[font]);
        let mut own = Session::with_pages(&library, &[&[font]], 0).expect("session");
        let mut context = own.flat_context().unwrap();
        let mut rng = Rng::new(setting("FLAT_SEED", 1));
        for round in 0..setting("FLAT_STEPS", 60) {
            let mut text = Vec::new();
            for _ in 0..30 {
                text.extend(utf16(rng.pick(pieces).unwrap()));
            }
            // Letters of the other direction lay the signs and spaces between them out otherwise.
            if direction == 2 && pieces == KERNED {
                text.retain(|unit| !(0x28..0x40).contains(unit));
            }
            let config = FlatConfig {
                // A word too long for its line is only broken where that is safe, which its arrows
                // decide by the text around it.
                wrap: if pieces == signs {
                    3
                } else {
                    [2, 3][rng.below(2)]
                },
                direction,
                ..plain_config([30.0, 47.0, 80.0, 200.0][rng.below(4)])
            };
            let mut set = |text: &[u16]| {
                let mut flat = FlatParagraph::new(&mut context, config).unwrap();
                flat.set_text(&mut context, text).unwrap();
                flat
            };
            let whole = set(&text);
            let flags: Vec<u8> = whole.cluster_flags().collect();
            let mut lines = drawn_lines(&whole).into_iter();
            for line in whole.lines() {
                corrected += usize::from(
                    line.cluster_end > 0 && flags[line.cluster_end as usize - 1] & (1 << 6) != 0,
                );
                let at = |cluster: u32| {
                    let starts = whole.cluster_starts();
                    starts
                        .get(cluster as usize)
                        .map_or(text.len(), |at| *at as usize)
                };
                let own = &text[at(line.cluster_start)..at(line.cluster_end)];
                let alone = drawn_lines(&set(own)).concat();
                if alone.is_empty() {
                    continue;
                }
                let drawn = lines.next().unwrap();
                // At the start of a text such a space has the paragraph's level. After a word
                // too long for its line it has the level of the words around it.
                if (direction == 2) != (font == "amiri") && own[0] == 0x20 {
                    continue;
                }
                let places =
                    |line: &LineGlyphs| line.iter().map(|glyph| glyph.1).collect::<Vec<_>>();
                assert!(
                    same_line(&drawn, &alone),
                    "{font} {direction} round {round}, {config:?}: {:?} in {:?}: {:?}, alone {:?}",
                    String::from_utf16_lossy(own),
                    String::from_utf16_lossy(&text),
                    places(&drawn),
                    places(&alone),
                );
            }
        }
    }
    assert!(
        corrected > 1000,
        "{corrected} lines end where shaping reaches across"
    );
}

/// Where the lines of `text` start.
fn line_starts(fonts: &[&str], text: &str, config: FlatConfig) -> Vec<u32> {
    let library = library(fonts);
    let mut own = Session::with_pages(&library, &[fonts], 0).expect("session");
    let mut context = own.flat_context().unwrap();
    let mut flat = FlatParagraph::new(&mut context, config).unwrap();
    flat.set_text(&mut context, &utf16(text)).unwrap();
    let starts = flat.cluster_starts();
    let of = |line: &FlatLine| starts[line.cluster_start as usize];
    flat.lines().iter().map(of).collect()
}

/// The digits decide the direction of `? 100%` among Hebrew, so shaping calls the space before
/// them unsafe to break. The line still ends there, where the text fits.
#[test]
fn a_line_breaks_before_digits_that_decide_a_direction() {
    let text = "ABC-123 \u{5e9}\u{5dc}\u{5d5}\u{5dd} \u{2067}\u{5e2}\u{5d1}\u{5e8}\u{5d9}\u{5ea}\u{2069} $9.99\u{60c} (v1.2) ABC-123 the \u{662}\u{660} [\u{641}\u{64a}] \u{2066}left\u{2069} (v1.2) \u{648} \u{5e9}\u{5dc}\u{5d5}\u{5dd} \u{202b}\u{639}\u{631}\u{628}\u{64a}\u{202c} \u{648} ABC-123 \u{643}\u{62a}\u{627}\u{628} (book) [\u{641}\u{64a}] \u{5d0}\u{5d1}\u{5d2} 42 \u{5d3}\u{5d4}: \u{200e}? 100% \u{202b}\u{639}\u{631}\u{628}\u{64a}\u{202c} \u{648} \u{648} ABC-123 \u{200f}! \u{202e}abc\u{202c} \u{5d0}\u{5d1}\u{5d2} 42 \u{5d3}\u{5d4} \u{200e}? \u{200f}!! \u{202e}abc\u{202c} \u{200e}? C++ 100% ";
    for direction in [1, 2] {
        let config = FlatConfig {
            font_size: 16.0,
            direction,
            ..plain_config(417.0)
        };
        let starts = line_starts(&["inter", "amiri"], text, config);
        assert_eq!(
            starts[..3],
            [0, 62, 124],
            "direction {direction}: {starts:?}"
        );
    }
}

/// A line breaks at a space whatever the word after it is, in either direction, and other text
/// in the paragraph has no say in it.
#[test]
fn a_line_breaks_at_a_space_that_shaping_reaches_across() {
    let config = |font_size, width, direction| FlatConfig {
        font_size,
        direction,
        ..plain_config(width)
    };
    let arabic = "\u{64a}\u{629} \u{643}\u{62a}";
    assert_eq!(
        line_starts(&["amiri"], arabic, config(16.0, 30.0, 2)),
        [0, 3]
    );
    let by_character = FlatConfig {
        wrap: 3,
        ..config(16.0, 20.0, 1)
    };
    let conjunct = line_starts(
        &["devanagari"],
        "\u{915}\u{915}\u{928}\u{94d}\u{926}\u{940}",
        by_character,
    );
    assert_eq!(conjunct, [0, 1, 2]);
    for direction in [1, 2] {
        let starts = line_starts(&["inter"], " a%) b", config(16.0, 30.0, direction));
        assert_eq!(starts, [0, 1, 2, 5], "direction {direction}");
        for text in ["A V A V", "A V A V\n\u{628}"] {
            let starts = line_starts(&["fredoka"], text, config(16.0, 14.0, direction));
            assert_eq!(starts[..4], [0, 2, 4, 6], "{text:?}, direction {direction}");
        }
    }
}

#[test]
fn a_layout_after_the_edges_were_forgotten_equals_a_cold_one() {
    let library = library(&["fredoka", "amiri"]);
    let mut own = Session::with_pages(&library, &[&["fredoka", "amiri"]], 0).unwrap();
    let mut context = own.flat_context().unwrap();
    // Kerned letters have edges that differ, and joined ones without a safe place are shaped in
    // whole lines, which soon is more than is kept.
    let letters = utf16("\u{628}\u{62c}\u{633}\u{639}\u{641}\u{643}\u{645}\u{647}");
    let mut rng = Rng::new(setting("FLAT_SEED", 1));
    let mut text = utf16(&"AVATAR To Wave, WAVATAVA. ".repeat(4));
    text.extend((0..120).map(|_| rng.pick(&letters).unwrap()));
    let mut config = FlatConfig {
        font_size: 16.0,
        wrap: 3,
        direction: 1,
        ..plain_config(60.0)
    };
    let mut flat = FlatParagraph::new(&mut context, config).unwrap();
    flat.set_text(&mut context, &text).unwrap();
    let (mut cleared, mut oldest) = (0, config.width);
    for step in 0..1000 {
        // Every other width breaks the first line where the oldest kept edges are.
        config.width = if step % 2 == 0 {
            30.0 + rng.below(3001) as f32 * 0.05
        } else {
            oldest + rng.below(100) as f32 * 0.05
        };
        let kept = flat.edge_clusters();
        flat.resize(&mut context, config.width).unwrap();
        if flat.edge_clusters() < kept {
            (cleared, oldest) = (cleared + 1, config.width);
        }
        let mut cold = FlatParagraph::new(&mut context, config).unwrap();
        cold.set_text(&mut context, &text).unwrap();
        assert!(
            Drawn::of(&flat).unwrap() == Drawn::of(&cold).unwrap(),
            "step {step}, cleared {cleared} times"
        );
    }
    println!("cleared {cleared} times");
    assert!(cleared > 0);
}

#[test]
fn resizes_and_edits_keep_no_more_edges_than_a_few_layouts_need() {
    let library = library(&["fredoka"]);
    let mut own = Session::new(&library, &[&["fredoka"]]).unwrap();
    let mut context = own.flat_context().unwrap();
    let config = FlatConfig {
        font_size: 16.0,
        wrap: 3,
        direction: 1,
        ..plain_config(30.0)
    };
    let text = utf16(&"AVATAR To Wave, WAVATAVA. ".repeat(40));
    let mut flat = FlatParagraph::new(&mut context, config).unwrap();
    flat.set_text(&mut context, &text).unwrap();
    let first = flat.edge_clusters();
    // Two widths that share few breaks shape nothing once both were seen.
    for step in 0..10 {
        flat.resize(&mut context, [37.0, 30.0][step % 2]).unwrap();
        assert!(step == 0 || flat.work().shaped_units == 0, "step {step}");
    }
    let mut most = first;
    for step in 0..3000_u32 {
        let width = 30.0 + (step * 7 % 3001) as f32 * 0.05;
        flat.resize(&mut context, width).unwrap();
        most = most.max(flat.edge_clusters());
    }
    let resized = most;
    for step in 0..3000 {
        let (removed, inserted) = [(0, "V"), (1, "")][step / 40 % 2];
        flat.replace(&mut context, step % 13, removed, &utf16(inserted))
            .unwrap();
        most = most.max(flat.edge_clusters());
    }
    println!("first {first} resized {resized} most {most}");
    assert!(first > 0 && most < text.len() * 9, "{first}, then {most}");
}

/// A line too wide for its column leaves it on the far side, as in the browsers.
#[test]
fn a_line_too_wide_begins_at_its_own_edge() {
    let library = library(&["amiri"]);
    let mut own = Session::with_pages(&library, &[&["amiri"]], 0).expect("session");
    let mut context = own.flat_context().unwrap();
    let text = utf16(
        "\u{627}\u{644}\u{633}\u{644}\u{627}\u{645} \u{627}\u{644}\u{633}\u{644}\u{627}\u{645}",
    );
    let mut spans = [1, 2].map(|direction| {
        let config = FlatConfig {
            wrap: 1,
            font_size: 16.0,
            direction,
            ..plain_config(60.0)
        };
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        flat.set_text(&mut context, &text).unwrap();
        let width = flat.lines()[0].advance as f32;
        assert!(width > 61.0 && flat.lines().len() == 1);
        let places = drawn_lines(&flat).concat();
        let left = places
            .iter()
            .fold(f32::MAX, |left, glyph| left.min(glyph.1));
        (left, width)
    });
    // Its letters are where they are left to right, moved so that it ends at the right edge.
    spans[1].0 += spans[1].1 - 60.0;
    assert!((spans[0].0 - spans[1].0).abs() < 1e-2, "{spans:?}");
}

/// Nothing is shaped across the start of a run, so such a line needs no edge, even if the run
/// begins with a mark that leaves no glyph.
#[test]
fn a_line_breaks_before_a_mark_that_draws_nothing_at_the_start_of_a_run() {
    let mut library = library(&["inter"]);
    // It has neither a space nor the mark.
    let bare = include_bytes!(
        "../../../../../benches/fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf"
    );
    library.insert("bare", bare.to_vec()).unwrap();
    let mut own = Session::new(&library, &[&["bare", "inter"]]).unwrap();
    let mut context = own.flat_context().unwrap();
    let config = FlatConfig {
        font_size: 16.0,
        ..plain_config(52.0)
    };
    for text in ["c ciWcd", "c \u{200f}ciWcd"] {
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        flat.set_text(&mut context, &utf16(text)).unwrap();
        let starts: Vec<_> = flat.lines().iter().map(|line| line.cluster_start).collect();
        assert_eq!((starts, flat.edge_clusters()), (vec![0, 2], 0), "{text:?}");
    }
}

/// A text that changes its font takes later edits when the font it had is gone.
#[test]
fn a_text_needs_no_font_it_no_longer_has() {
    let library = library(&["inter", "source-serif"]);
    let session = || Session::new(&library, &[&["inter"], &["source-serif"]]).unwrap();
    let mut own = session();
    let styles = |text: &str, stack| {
        let mut model = model(&utf16(text), 300.0, (0.0, 0.0), 0);
        model.root.font_stack = stack;
        let mut other = session();
        other.step(&model, &[], Route::FULL).unwrap();
        other.flat_styles().unwrap()
    };
    let mut flat =
        FlatParagraph::new(&mut own.flat_context().unwrap(), plain_config(300.0)).unwrap();
    let mut renderer = Renderer::default();
    set_whole(
        &mut flat,
        &mut own.flat_context().unwrap(),
        &utf16("abc"),
        styles("abc", 0),
    )
    .unwrap();
    renderer.read(&mut flat, &mut own, 0).unwrap();
    for (step, removed, inserted, text) in [(1, 0, "", "abc"), (2, 0, "d", "abcd"), (3, 4, "", "")]
    {
        let mut context = own.flat_context().unwrap();
        let start = if removed == 0 {
            text.len() - inserted.len()
        } else {
            0
        };
        flat.update(
            &mut context,
            start,
            removed,
            &utf16(inserted),
            Some(styles(text, 1)),
        )
        .unwrap();
        renderer.read(&mut flat, &mut own, step).unwrap();
        if step == 1 {
            own.dispose_stack(0).unwrap();
        }
    }
}

/// Text, style, width and wrap change together in one fit, and leave what a new paragraph has.
#[test]
fn a_change_of_everything_equals_a_cold_layout() {
    let words = [
        "office ",
        "AVATAR ",
        "\u{643}\u{62a}\u{627}\u{628} ",
        "fif",
        "To",
        " ",
    ];
    let library = library(&["fredoka", "amiri"]);
    let mut own = Session::with_pages(&library, &[&["fredoka", "amiri"]], 0).unwrap();
    let mut context = own.flat_context().unwrap();
    for seed in 0..8 {
        let mut rng = Rng::new(seed);
        let mut config = plain_config(120.0);
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        let mut text = Vec::new();
        for step in 0..150 {
            let (mut start, mut removed, mut inserted) = (0, 0, Vec::new());
            if rng.below(3) != 0 {
                start = rng.below(text.len() + 1);
                removed = rng.below(6).min(text.len() - start);
                inserted = utf16(rng.pick(&words).unwrap());
                text.splice(start..start + removed, inserted.iter().copied());
            }
            if rng.below(2) == 0 {
                config.width = 20.0 + rng.below(200) as f32;
                config.wrap = 1 + rng.below(3) as u8;
            }
            let restyled = rng.below(2) == 0;
            if restyled {
                config.letter_spacing = rng.below(2) as f32;
                config.foreground_rgba ^= rng.below(2) as u32;
                config.direction = rng.below(3) as u8;
            }
            let change = FlatChange {
                text: Some(FlatText {
                    start,
                    removed,
                    inserted: &inserted,
                }),
                styles: restyled.then(|| config.styles(text.len())),
                settings: Some(FlatSettings {
                    width: config.width,
                    wrap: config.wrap,
                }),
            };
            flat.apply(&mut context, change).unwrap();
            assert!(flat.work().fitted_lines as usize <= flat.lines().len());
            let mut cold = FlatParagraph::new(&mut context, config).unwrap();
            cold.set_text(&mut context, &text).unwrap();
            assert_eq!(
                flat.lines().len(),
                cold.lines().len(),
                "seed {seed} step {step}"
            );
            assert!(
                Drawn::of(&flat).unwrap() == Drawn::of(&cold).unwrap(),
                "seed {seed} step {step}"
            );
        }
    }
}

/// The draws in the order that they paint, each with what it draws.
fn draws_of(host: &HostBuffers) -> impl Iterator<Item = (&DrawRecord, &PrimitiveRecord)> {
    let own = |draw: &DrawRecord| &host.primitives()[draw.primitive_start as usize];
    host.draws().iter().map(move |draw| (draw, own(draw)))
}

/// Every row drawn of these texts, with what draws it: the program, the resource, the material, the
/// layer and the clip.
type Rows = Vec<([u32; 6], Vec<u8>)>;

/// By key, and the rows of a key in the order that they are drawn: text by text.
fn rows_of(texts: &[(u32, &mut FlatParagraph)], order: &[u32]) -> Rows {
    let mut rows = Vec::new();
    for at in order {
        let text = &texts[*at as usize].1;
        let [under, over] = text.decoration_layers();
        let (below, above) = (under.table.iter(), over.table.iter());
        let tables = text.tables().iter();
        for (layer, draws, tables) in [
            (0, &under.draws[..], below.collect::<Vec<_>>()),
            (1, text.draws(), tables.collect()),
            (2, &over.draws, above.collect()),
        ] {
            for draw in draws {
                let own = |table: &&&FlatTable| {
                    (table.technique, table.program_variant)
                        == (draw.technique, draw.program_variant)
                };
                let table = tables.iter().find(own).unwrap();
                let key = [
                    draw.technique,
                    u32::from(draw.program_variant),
                    draw.resource.id,
                    draw.material,
                    layer,
                    text.owner().clip_id,
                ];
                for row in draw.record_start..draw.record_end() {
                    let row = row as usize;
                    let columns = table.buffers.iter().zip(&table.strides);
                    let bytes =
                        columns.flat_map(|(bytes, stride)| &bytes[row * stride..][..*stride]);
                    let bytes: Vec<u8> = bytes.copied().collect();
                    if bytes.iter().all(|byte| *byte == 0) {
                        continue;
                    }
                    rows.push((key, bytes));
                }
            }
        }
    }
    rows.sort_by_key(|(key, _)| *key);
    rows
}

/// By key, and the rows of a key in the order that they paint.
fn rows_drawn(host: &HostBuffers) -> Rows {
    let held: BTreeMap<u32, &[u8]> = host.iter().collect();
    let mut rows = Rows::new();
    let paints = |draw: &DrawRecord| (draw.depth_key, draw.order_token);
    assert!(host.draws().is_sorted_by_key(paints));
    for (draw, primitive) in draws_of(host) {
        let buffers = &host.bindings()[draw.buffer_start as usize..][..draw.buffer_count as usize];
        let key = [
            primitive.technique_id,
            u32::from(draw.program_variant),
            primitive.resource_id,
            draw.material_id,
            draw.depth_key,
            draw.clip_id,
        ];
        for row in primitive.record_index..primitive.record_index + primitive.record_count {
            let bytes = buffers.iter().flat_map(|buffer| {
                let stride = (buffer.byte_length / buffer.capacity_records) as usize;
                &held[&buffer.id][row as usize * stride..][..stride]
            });
            rows.push((key, bytes.copied().collect()));
        }
    }
    sorted(rows)
}

/// Without the rows that draw nothing. Those of a key stay in the order that they are drawn.
fn sorted(mut rows: Rows) -> Rows {
    rows.retain(|(_, bytes)| bytes.iter().any(|byte| *byte != 0));
    rows.sort_by_key(|(key, _)| *key);
    rows
}

/// Texts that come, go, grow and shrink, drawn from buffers they share: every publication leaves the
/// renderer with the rows and placements of each text, and with nothing else. A publisher that is told
/// which texts changed says what one says that looks at all of them.
#[test]
fn texts_that_share_buffers_draw_what_each_of_them_holds() {
    let library = library(&["inter", "amiri"]);
    for (seed, pages) in [(1, 1), (2, 1), (3, 2), (4, 1)] {
        let mut rng = Rng::new(seed);
        let mut own = Session::with_pages(&library, &[&["inter", "amiri"]], pages).unwrap();
        let mut texts: BTreeMap<u32, FlatParagraph> = BTreeMap::new();
        let mut ranks: BTreeMap<u32, usize> = BTreeMap::new();
        let mut publisher = FlatPublisher::default();
        let mut host = HostBuffers::default();
        let (mut thorough, mut its_host) = (FlatPublisher::default(), HostBuffers::default());
        let (mut published, mut changed) = (Vec::new(), BTreeSet::new());
        let mut told = 0;
        let mut gone = BTreeSet::new();
        let words = ["lorem ", "ipsum\n", "سلام ", "of ", "consectetur "];
        for step in 0..setting("FLAT_STEPS", 150) {
            let most = if step % 60 < 40 { 40 } else { 3 };
            // One that only goes away is all that the renderer is told then.
            if step % 3 == 1 && !texts.is_empty() {
                let one = *texts.keys().nth(rng.below(texts.len())).unwrap();
                texts.remove(&one);
                gone.insert(one);
            }
            for _ in 0..if step % 3 == 1 { 0 } else { 1 + rng.below(4) } {
                let mut id = 1 + rng.below(60) as u32;
                // Mostly nothing but the texts there are changes.
                if step % 6 > 2 && !texts.is_empty() {
                    id = *texts.keys().nth(rng.below(texts.len())).unwrap();
                }
                let context = &mut own.flat_context().unwrap();
                if texts.len() > most
                    || step % 6 <= 2 && texts.contains_key(&id) && rng.below(6) == 0
                {
                    let one = *texts.keys().nth(rng.below(texts.len())).unwrap();
                    texts.remove(&one);
                    gone.insert(one);
                }
                // The next publication comes before the id is used again.
                if texts.len() > most || gone.contains(&id) {
                    continue;
                }
                ranks.entry(id).or_insert_with(|| rng.below(1000));
                if rng.below(60) == 0 {
                    ranks.insert(id, rng.below(1000));
                }
                let new = || FlatParagraph::new(context, plain_config(300.0)).unwrap();
                let text = texts.entry(id).or_insert_with(new);
                let units = text.text().len();
                let length = if rng.below(8) == 0 { 200 } else { rng.below(6) };
                let inserted: String = (0..length).map(|_| words[rng.below(words.len())]).collect();
                let mut at = rng.below(units + 1);
                let mut removed = rng.below(units - at + 1);
                let mut inserted = utf16(&inserted);
                // Another letter in place of the first moves nothing but the ink.
                if units != 0 && rng.below(3) == 0 {
                    (at, removed, inserted) = (0, 1, utf16(if step % 2 == 0 { "i" } else { "W" }));
                }
                let context = &mut own.flat_context().unwrap();
                // Lines under the text, through it, both or none; and more lines of it or fewer.
                let config = FlatConfig {
                    decorations: [0, 1, 4, 5][rng.below(4)],
                    ..plain_config(300.0)
                };
                let styles = config.styles(units - removed + inserted.len());
                let styles = (rng.below(2) == 0).then_some(styles);
                text.update(context, at, removed, &inserted, styles)
                    .unwrap();
                if rng.below(4) == 0 {
                    let width = [40.0, 120.0, 300.0][rng.below(3)];
                    text.resize(context, width).unwrap();
                }
                let owner = FlatOwner {
                    // The codec draws transforms apart, so only texts without one share a draw.
                    paragraph_id: if seed % 2 == 0 { id } else { 0 },
                    transform_index: id,
                    clip_id: u32::from(id % 7 == 0),
                    ..text.owner()
                };
                text.set_owner(context, owner).unwrap();
                changed.insert(id);
            }
            if step % 5 == 3 {
                continue;
            }
            let context = own.flat_context().unwrap();
            let mut all: Vec<_> = texts.iter_mut().map(|(id, text)| (*id, text)).collect();
            let checkpoint = step % 40 == 39;
            let mut order: Vec<u32> = (0..all.len() as u32).collect();
            order.sort_by_key(|at| ranks[&all[*at as usize].0]);
            let ids: Vec<u32> = order.iter().map(|at| all[*at as usize].0).collect();
            let places: Vec<usize> = (0..all.len())
                .filter(|at| changed.contains(&all[*at].0))
                .collect();
            let places = (ids == published).then_some(&places[..]);
            told += u32::from(places.is_some());
            for (publisher, host, places) in [
                (&mut publisher, &mut host, places),
                (&mut thorough, &mut its_host, None),
            ] {
                publisher
                    .publish(&context, &mut all, &order, places, checkpoint, false)
                    .unwrap();
                host.receive(publisher).unwrap();
            }
            assert_eq!(host.draws(), its_host.draws(), "seed {seed} step {step}");
            assert_eq!(host.primitives(), its_host.primitives());
            assert_eq!(host.bindings(), its_host.bindings());
            (published, changed) = (ids, BTreeSet::new());
            assert_eq!(
                rows_drawn(&host),
                rows_of(&all, &order),
                "seed {seed} step {step}"
            );
            let bases: Vec<u32> = all.iter().map(|(_, text)| text.owner().slot_base).collect();
            let placements = host
                .iter()
                .find(|(id, _)| host.bindings().iter().all(|own| own.id != *id));
            let mut slots = Vec::new();
            for ((_, text), base) in all.iter().zip(&bases) {
                let own = *base..*base + text.placements().len() as u32;
                for draw in text.draws() {
                    let table = &text.tables()[0].buffers[FIELDS / 4];
                    let named = table.chunks_exact(4).map(|own| own.try_into().unwrap());
                    let mut named = named.map(u32::from_le_bytes);
                    // Slack between records is zeros.
                    let drawn = draw.record_start as usize..draw.record_end() as usize;
                    let named = named.by_ref().take(drawn.end).skip(drawn.start);
                    let bad = named.filter(|slot| *slot != 0 && !own.contains(slot));
                    assert_eq!(bad.count(), 0, "seed {seed} step {step}");
                }
                slots.extend(own);
            }
            let all_slots = slots.len();
            slots.sort_unstable();
            slots.dedup();
            assert_eq!(slots.len(), all_slots, "two texts have a slot");
            for ((id, text), base) in all.iter().zip(bases) {
                for (slot, (place, glyphs)) in
                    text.placements().iter().zip(text.glyph_bases()).enumerate()
                {
                    let row = &placements.unwrap().1[(base as usize + slot) * 16..][..12];
                    let expected = [place[0], place[1], *glyphs as f32];
                    let expected: Vec<u8> =
                        expected.iter().flat_map(|own| own.to_le_bytes()).collect();
                    assert_eq!(
                        row, expected,
                        "seed {seed} step {step} text {id} slot {slot}"
                    );
                }
            }
            publisher.published();
            thorough.published();
            gone.clear();
            for (_, text) in &mut all {
                text.clear_dirty();
            }
        }
        assert!(told > 20, "{told}");
    }
}

/// A font paints where the first glyph of it stands, and all of it there: also where it needs a
/// second buffer, where a text mixes fonts, and where they have programs of their own.
#[test]
fn a_font_paints_where_its_first_glyph_stands() {
    let library = library(&["inter", "cjk-jp", "amiri"]);
    let mut own = Session::with_pages(&library, &[&["inter", "cjk-jp", "amiri"]], 1).unwrap();
    let context = &mut own.flat_context().unwrap();
    let words = ["over", "\u{6f22}", "\u{628}\u{62a}"];
    // Which of them a text has, and in what order.
    let mixed = |text: usize, times: usize| {
        let word = |at: usize| words[(text + at * (1 + text % 2)) % 3].repeat(times);
        let words: Vec<_> = (0..1 + text % 3).map(word).collect();
        utf16(&words.join(" "))
    };
    let mut texts: Vec<_> = (0..16)
        .map(|at| {
            let mut text = FlatParagraph::new(context, plain_config(300.0)).unwrap();
            text.set_text(context, &mixed(at, 1)).unwrap();
            text
        })
        .collect();
    let mut publisher = FlatPublisher::default();
    let mut host = HostBuffers::default();
    let ascending: Vec<u32> = (0..16).collect();
    let mut cuts = 0;
    for step in 0..48_usize {
        if step != 0 {
            let at = step * 5 % 16;
            texts[at]
                .set_text(context, &mixed(at + step / 8, step))
                .unwrap();
        }
        let mut order = ascending.clone();
        order.rotate_left(step / 4);
        let mut all: Vec<_> = (0..).zip(&mut texts).collect();
        publisher
            .publish(context, &mut all, &order, None, false, false)
            .unwrap();
        host.receive(&publisher).unwrap();
        let mut fonts: Vec<_> = draws_of(&host).map(|(_, own)| own.resource_id).collect();
        let draws = fonts.len();
        fonts.dedup();
        cuts += usize::from(draws > fonts.len());
        let mut stand = Vec::new();
        for text in order.iter().map(|at| &texts[*at as usize]) {
            for draw in text.draws() {
                if !stand.contains(&draw.resource.id) {
                    stand.push(draw.resource.id);
                }
            }
        }
        assert_eq!(fonts, stand, "step {step}");
        let all: Vec<_> = (0..).zip(&mut texts).collect();
        assert_eq!(rows_drawn(&host), rows_of(&all, &order), "step {step}");
        publisher.published();
        texts.iter_mut().for_each(FlatParagraph::clear_dirty);
    }
    assert_ne!(cuts, 0, "no text left its place");
}

/// The widths that a measurement keeps are those of the text as it is now.
#[test]
fn a_measurement_after_a_change_is_that_of_a_fresh_paragraph() {
    let library = library(&["inter", "amiri"]);
    let mut own = Session::with_pages(&library, &[&["inter"], &["amiri"]], 1).unwrap();
    let context = &mut own.flat_context().unwrap();
    let text = utf16("To measure is to know\nwhat the widest word is");
    let mut config = plain_config(120.0);
    let mut flat = FlatParagraph::new(context, config).unwrap();
    flat.set_text(context, &text).unwrap();
    let mut widths = BTreeSet::new();
    let mut measured = |flat: &mut FlatParagraph| {
        let mut own = Vec::new();
        flat.measure(&mut own, true).unwrap();
        let bits = |own: &SemanticRecord| {
            let widths = [own.min_content_width, own.max_content_width];
            [widths[0], widths[1], own.inline_extent, own.block_extent].map(f32::to_bits)
        };
        let bits: Vec<_> = own.iter().map(bits).collect();
        widths.insert(bits[0]);
        bits
    };
    measured(&mut flat);
    let changes: [fn(&mut FlatConfig); 5] = [
        |own| own.letter_spacing = 2.0,
        |own| own.font_stack += 1,
        |own| own.wrap = 3,
        |own| own.width = 60.0,
        |own| own.font_size *= 2.0,
    ];
    for (at, change) in changes.iter().enumerate() {
        change(&mut config);
        let settings = FlatSettings {
            width: config.width,
            wrap: config.wrap,
            ..flat.settings()
        };
        let styled = settings == flat.settings();
        let change = FlatChange {
            settings: Some(settings),
            styles: styled.then(|| config.styles(text.len())),
            ..FlatChange::default()
        };
        flat.apply(context, change).unwrap();
        let mut fresh = FlatParagraph::new(context, config).unwrap();
        fresh.set_text(context, &text).unwrap();
        assert_eq!(measured(&mut flat), measured(&mut fresh), "change {at}");
    }
    assert_eq!(widths.len(), 6);
}

/// A line of two fonts tells the cap and x-height of the one that reaches higher, where neither
/// makes the line taller.
#[test]
fn a_line_of_two_fonts_tells_the_heights_of_both() {
    let library = library(&["inter", "amiri"]);
    let session = || Session::with_pages(&library, &[&["inter"], &["amiri"]], 1).unwrap();
    let text = utf16("small LARGE");
    let mut own = session();
    let mut tops = BTreeSet::new();
    for (first, second) in [(0, 0), (1, 1), (0, 1), (1, 0)] {
        let span = |id, start, end, stack| Span {
            id,
            start,
            end,
            style: SpanStyle {
                font_stack: Some(stack),
                ..SpanStyle::default()
            },
        };
        let spans = [span(2, 0, 6, first), span(3, 6, 11, second)];
        let mut cold = session();
        let model = styled(model(&text, 300.0, (0.0, 0.0), 0), &spans);
        let output = cold.step(&model, &[], Route::FULL).unwrap();
        let context = &mut own.flat_context().unwrap();
        let mut flat = FlatParagraph::new(context, plain_config(300.0)).unwrap();
        set_whole(&mut flat, context, &text, cold.flat_styles().unwrap()).unwrap();
        let cold = capture(&cold, &output).unwrap();
        compare(&mut flat, &cold).unwrap();
        let mut measured = Vec::new();
        flat.measure(&mut measured, true).unwrap();
        tops.insert([measured[1].cap_height_top, measured[1].x_height_top].map(f32::to_bits));
    }
    assert!(tops.len() > 1);
}

/// A label does not split the draw of the labels around it for what it draws with another program.
#[test]
fn labels_of_two_programs_are_one_draw_of_each_font() {
    let library = library(&["inter", "cjk-jp", "amiri"]);
    let mut own = Session::with_pages(&library, &[&["inter", "cjk-jp", "amiri"]], 1).unwrap();
    let context = &mut own.flat_context().unwrap();
    let mut labels: Vec<_> = (0..100)
        .map(|at| {
            let mut label = FlatParagraph::new(context, plain_config(300.0)).unwrap();
            let words = utf16(["over \u{6f22}", "\u{628} \u{6f22}"][at % 2]);
            label.set_text(context, &words).unwrap();
            label
        })
        .collect();
    for label in &labels[..2] {
        let programs: BTreeSet<_> = (label.draws().iter().map(|own| own.program_variant)).collect();
        assert_eq!(programs.len(), 2);
    }
    let mut publisher = FlatPublisher::default();
    let mut host = HostBuffers::default();
    let mut all: Vec<_> = (0..).zip(&mut labels).collect();
    let order: Vec<u32> = (0..100).collect();
    publisher
        .publish(context, &mut all, &order, None, false, false)
        .unwrap();
    host.receive(&publisher).unwrap();
    assert_eq!(draws_of(&host).count(), 3);
}

/// Labels of one font and clip are one draw, whatever font the labels between them have, and a
/// changed one sends its own rows.
#[test]
fn labels_are_one_draw_and_one_of_them_changes_alone() {
    let library = library(&["inter", "amiri"]);
    let mut own = Session::with_pages(&library, &[&["inter"], &["amiri"]], 1).unwrap();
    let mut labels = Vec::new();
    for id in 0..1000 {
        let context = &mut own.flat_context().unwrap();
        let config = FlatConfig {
            font_stack: FIRST_STACK_HANDLE + id % 2,
            ..plain_config(300.0)
        };
        let mut label = FlatParagraph::new(context, config).unwrap();
        label
            .set_text(context, &utf16(&format!("label {id}")))
            .unwrap();
        labels.push(label);
    }
    let mut publisher = FlatPublisher::default();
    let mut host = HostBuffers::default();
    let mut sizes = Vec::new();
    for (changed, at) in [None, Some(0), Some(500), Some(999)]
        .into_iter()
        .enumerate()
    {
        let context = &mut own.flat_context().unwrap();
        if let Some(at) = at {
            labels[at]
                .replace(context, 0, 1, &utf16(["", "la", "", "x"][changed]))
                .unwrap();
        }
        let mut all: Vec<_> = (0..).zip(&mut labels).collect();
        let order: Vec<u32> = (0..1000).collect();
        let places = at.map(|at| [at]);
        let places = places.as_ref().map(|places| &places[..]);
        publisher
            .publish(context, &mut all, &order, places, false, false)
            .unwrap();
        sizes.push(host.receive(&publisher).unwrap());
        assert_eq!(host.draws().len(), 2);
        assert_eq!(rows_drawn(&host), rows_of(&all, &order));
        publisher.published();
        labels.iter_mut().for_each(FlatParagraph::clear_dirty);
    }
    // Of a codec that stores every field; a page of 8 rows is the least that is sent.
    assert!(sizes[1..].iter().all(|bytes| *bytes < 3072), "{sizes:?}");
}
