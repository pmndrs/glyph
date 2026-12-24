//! What the library says of scripts: which style each is shaped in, the order a style's features
//! apply in, and the steps it takes with its text. Nothing here is in the runtime.

use super::tag;
use crate::program::wire::*;
use crate::program::{RUNS_BACKWARD, RUNS_EITHER};
use std::collections::BTreeSet;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Kind {
    Plain,
    Arabic,
    /// Arabic in all but one stage.
    Syriac,
    Hebrew,
    Thai,
    Hangul,
    Indic,
    Khmer,
    Myanmar,
    /// Fonts with their own encoding of Myanmar.
    Zawgyi,
    /// The Universal Shaping Engine.
    Universal,
    /// Any script of a font that knows all about it, and whether marks are placed without its
    /// help.
    Untaught(bool),
}

/// How a script is shaped, and `FORWARD`, `BACKWARD` or `EITHER`.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Style {
    pub kind: Kind,
    pub way: u32,
    /// Whether letters stretch over the word after them.
    pub stretches: bool,
}

/// One script.
pub struct Script {
    pub name: [u8; 4],
    kind: Kind,
    way: u32,
}

/// Scripts by their kind and way.
#[rustfmt::skip]
const SCRIPTS: &[(Kind, u32, &[u8])] = &[
    (Kind::Plain, FORWARD, b"LatnGrekCyrlZyyyZinhZzzzAghbArmnBamuBassBopoBraiCansCariCherCoptDsrt\
ElbaEthiGeorGlagGothHaniHiraHluwKanaLinaLinbLisuLyciMrooNshuOgamOlckOsgeOsmaPaucPermSgnwShawSora\
TaluTangUgarVaiiWaraXpeoXsuxYiiiZmth"),
    (Kind::Plain, BACKWARD, b"ThaaSamrCprtArmiPalmNbatHatrPhnxLydiMeroMercSarbNarbAvstPrtiPhliOrkh\
Mend"),
    (Kind::Plain, EITHER, b"HungItalRunr"),
    (Kind::Arabic, BACKWARD, b"Arab"),
    (Kind::Syriac, BACKWARD, b"Syrc"),
    (Kind::Hebrew, BACKWARD, b"Hebr"),
    (Kind::Thai, FORWARD, b"ThaiLaoo"),
    (Kind::Hangul, FORWARD, b"Hang"),
    (Kind::Indic, FORWARD, b"BengDevaGujrGuruKndaMlymOryaTamlTelu"),
    (Kind::Khmer, FORWARD, b"Khmr"),
    (Kind::Myanmar, FORWARD, b"Mymr"),
    (Kind::Zawgyi, FORWARD, b"Qaag"),
    (Kind::Universal, FORWARD, b"TibtMongSinhBuhdHanoTglgTagbLimbTaleBugiSyloBaliPhagChamKaliLepc\
RjngSaurSundEgypJavaKthiMteiLanaTavtBatkBrahCakmPlrdShrdTakrDuplGranKhojSindMahjModiHmngSiddTirh\
AhomMultBhksMarcNewaGonmSoyoZanbDogrGongMakaMedfNandHmnpWchoDiakKitsCpmnTnsaTotoVithKawiNagmGukh\
KraiOnaoSunuTodrTutgBerfTayoTolsJurcPcunSeal"),
    (Kind::Universal, BACKWARD, b"KharNkooMandManiPhlpAdlmRohgSogoSogdElymChrsYeziOugrGaraSidt"),
    (Kind::Universal, EITHER, b"Tfng"),
];

/// Scripts of the last kind whose letters join.
const JOINED: &[u8] = b"AdlmChrsRohgMandManiMongNkooOugrPhagPhlpSogd";

/// Those a font lists that are not among these, such as musical notation, have only its features.
pub fn others(listed: &BTreeSet<u32>) -> Vec<Script> {
    let mut known: BTreeSet<u32> = all().flat_map(|s| s.tags()).map(|t| tag(&t)).collect();
    known.extend([tag(b"DFLT"), tag(b"dflt")]);
    let others = listed.difference(&known).map(|t| t.to_be_bytes());
    others
        .filter(|name| name.iter().all(u8::is_ascii_lowercase))
        .map(|[first, rest @ ..]| Script {
            name: [first.to_ascii_uppercase(), rest[0], rest[1], rest[2]],
            kind: Kind::Plain,
            way: FORWARD,
        })
        .collect()
}

/// All scripts there are.
pub fn all() -> impl Iterator<Item = Script> {
    SCRIPTS.iter().flat_map(|(kind, way, names)| {
        let names = names.chunks_exact(4).map(|name| name.try_into().unwrap());
        names.map(|name| Script {
            name,
            kind: *kind,
            way: *way,
        })
    })
}

/// What `Plan::new` takes for a script: its tag and the way it runs.
pub fn for_plans(name: [u8; 4]) -> u32 {
    let way = all().find(|script| script.name == name).map(|s| s.way);
    tag(&name) | [0, RUNS_BACKWARD, RUNS_EITHER][way.unwrap_or(FORWARD) as usize]
}

// What steps are told of a script, as bits.
const JOINS: u32 = 1;
const IS_MONGOLIAN: u32 = 2;
const IS_THAI: u32 = 4;
/// A syllable-initial ra is written as `ra, halant`, only as `ra, halant, zwj`, or with a
/// character of its own.
const REPH_IMPLICIT: u32 = 8;
const REPH_EXPLICIT: u32 = 16;
const REPH_ENCODED: u32 = 32;
/// Below-base forms are for consonants before the base too.
const BELOW_BEFORE: u32 = 64;
const IS_DEVANAGARI: u32 = 128;
const IS_KANNADA: u32 = 256;
const IS_MALAYALAM: u32 = 512;
/// Without half forms left vowels stay next to the base.
const NO_HALVES: u32 = 1024;

/// Bits above, for steps.
pub const TRAITS: [(&str, u32); 11] = [
    ("JOINS", JOINS),
    ("IS_MONGOLIAN", IS_MONGOLIAN),
    ("IS_THAI", IS_THAI),
    ("REPH_IMPLICIT", REPH_IMPLICIT),
    ("REPH_EXPLICIT", REPH_EXPLICIT),
    ("REPH_ENCODED", REPH_ENCODED),
    ("BELOW_BEFORE", BELOW_BEFORE),
    ("IS_DEVANAGARI", IS_DEVANAGARI),
    ("IS_KANNADA", IS_KANNADA),
    ("IS_MALAYALAM", IS_MALAYALAM),
    ("NO_HALVES", NO_HALVES),
];

/// Names steps know the numbers of `Script::parameters` by, after the glyph count, the buffer's
/// flags and which of its tags the font lists the script under: 0 when it does not, 1 for the
/// first, 2 and 3 for those that end so.
pub const PARAMETER_NAMES: [&str; PARAMETERS] = ["traits", "halant", "reph_place", "script"];

impl Script {
    pub fn parameters(&self) -> [u32; PARAMETERS] {
        // The virama, where a reph goes, and more.
        let indic = match &self.name {
            b"Deva" => (0x94D, 10, REPH_IMPLICIT | BELOW_BEFORE | IS_DEVANAGARI),
            b"Beng" => (0x9CD, 9, REPH_IMPLICIT | BELOW_BEFORE),
            b"Guru" => (0xA4D, 7, REPH_IMPLICIT | BELOW_BEFORE),
            b"Gujr" => (0xACD, 10, REPH_IMPLICIT | BELOW_BEFORE),
            b"Orya" => (0xB4D, 5, REPH_IMPLICIT | BELOW_BEFORE),
            b"Taml" => (0xBCD, 12, REPH_IMPLICIT | BELOW_BEFORE | NO_HALVES),
            b"Telu" => (0xC4D, 12, REPH_EXPLICIT),
            b"Knda" => (0xCCD, 12, REPH_IMPLICIT | IS_KANNADA),
            b"Mlym" => (
                0xD4D,
                5,
                REPH_ENCODED | BELOW_BEFORE | NO_HALVES | IS_MALAYALAM,
            ),
            b"Mong" => (0, 0, JOINS | IS_MONGOLIAN),
            b"Thai" => (0, 0, IS_THAI),
            name if JOINED.chunks_exact(4).any(|joined| joined == name) => (0, 0, JOINS),
            _ => (0, 0, 0),
        };
        let (halant, reph, traits) = indic;
        [traits, halant, reph, tag(&self.name)]
    }

    /// Whether rules count only without a context when steps ask what they would do.
    pub fn tests_alone(&self, version: u32) -> bool {
        self.kind == Kind::Indic && version == 2 && &self.name != b"Mlym"
    }

    /// Tags fonts list the script under, best first.
    pub fn tags(&self) -> Vec<[u8; 4]> {
        let old = match &self.name {
            b"Hira" => *b"kana",
            b"Laoo" => *b"lao ",
            b"Yiii" => *b"yi  ",
            b"Nkoo" => *b"nko ",
            b"Vaii" => *b"vai ",
            b"Zmth" => *b"math",
            name => name.map(|b| b.to_ascii_lowercase()),
        };
        let new = match &self.name {
            b"Beng" => b"bng",
            b"Deva" => b"dev",
            b"Gujr" => b"gjr",
            b"Guru" => b"gur",
            b"Knda" => b"knd",
            b"Mlym" => b"mlm",
            b"Orya" => b"ory",
            b"Taml" => b"tml",
            b"Telu" => b"tel",
            b"Mymr" => return vec![*b"mym2", old],
            _ => return vec![old],
        };
        let numbered = |n: u8| [new[0], new[1], new[2], n];
        vec![numbered(b'3'), numbered(b'2'), old]
    }

    /// The style for a font that lists substitutions of the script under a tag, if it does.
    pub fn style(&self, listed: Option<u32>, vertical: bool) -> Style {
        let is = |t: &[u8; 4]| listed == Some(tag(t));
        let is_general = is(b"DFLT") || is(b"latn");
        let kind = match self.kind {
            Kind::Arabic | Kind::Syriac if vertical => Kind::Plain,
            Kind::Syriac if is(b"DFLT") => Kind::Plain,
            Kind::Myanmar if is_general || is(b"mymr") => Kind::Plain,
            Kind::Indic | Kind::Universal if is_general => Kind::Plain,
            Kind::Indic if listed.is_some_and(|t| t as u8 == b'3') => Kind::Universal,
            kind => kind,
        };
        Style {
            kind,
            way: self.way,
            stretches: false,
        }
    }
}

const DEFAULTS: &[(&[u8; 4], u32)] = &[
    (b"Harf", ALWAYS),
    (b"HARF", ALWAYS),
    (b"Buzz", ALWAYS),
    (b"BUZZ", ALWAYS),
    (b"rvrn", ALWAYS),
    (b"abvm", ALWAYS),
    (b"blwm", ALWAYS),
    (b"ccmp", ALWAYS),
    (b"locl", ALWAYS),
    (b"mark", ALWAYS | MANUAL | APART),
    (b"mkmk", ALWAYS | MANUAL | APART),
    (b"rlig", ALWAYS),
    (b"rand", ALWAYS | RANDOM),
    // Fonts can kern and track without lookups, so the features take part in every plan.
    (b"trak", ALWAYS | KNOWN),
    (b"kern", HORIZONTAL | KNOWN),
    (b"vkrn", DOWN_ON_REQUEST | KNOWN),
    (b"calt", HORIZONTAL),
    (b"clig", HORIZONTAL),
    (b"curs", HORIZONTAL),
    (b"dist", HORIZONTAL),
    (b"liga", HORIZONTAL),
    (b"rclt", HORIZONTAL),
    (b"vert", VERTICAL),
    (b"frac", FOUND),
    (b"numr", FOUND),
    (b"dnom", FOUND),
    (b"ltra", LEFT_TO_RIGHT),
    (b"ltrm", LEFT_TO_RIGHT),
    (b"rtla", RIGHT_TO_LEFT),
    (b"rtlm", UNMIRRORED),
];

/// Forms a letter takes, in the order their features apply, which is also what the joining
/// automaton calls them, counted from one.
pub const FORMS: [&[u8; 4]; 7] = [
    b"isol", b"fina", b"fin2", b"fin3", b"medi", b"med2", b"init",
];

/// What a style adds to a plan, in order. Features come between pauses, and each pause may run a
/// step.
#[derive(Clone, Copy)]
enum Item {
    /// A feature every glyph gets, and what else is said of it.
    On(&'static [u8; 4], u32),
    /// A feature for the glyphs a step picks.
    Some(&'static [u8; 4], u32),
    Pause,
    /// A pause, unless the font has a feature that replaces contextual forms.
    PauseUnlessReplaced,
    Step(&'static str),
}

const JOINERS: u32 = MANUAL | APART;

fn items(style: Style) -> Vec<Item> {
    let kind = style.kind;
    use Item::*;
    let mut all = Vec::new();
    let on = |all: &mut Vec<Item>, names: &[&'static [u8; 4]], says| {
        all.extend(names.iter().map(|name| On(name, says)));
    };
    match kind {
        Kind::Arabic | Kind::Syriac => {
            let pause = if style.stretches {
                Step("find_pieces")
            } else {
                Pause
            };
            all.extend([On(b"stch", 0), pause]);
            on(&mut all, &[b"ccmp", b"locl"], MANUAL);
            all.push(Pause);
            for form in FORMS {
                // Arabic fonts were once shaped without these features.
                let is_known = kind == Kind::Arabic && !matches!(form[3], b'2' | b'3');
                let known = if is_known { KNOWN | NEEDED } else { 0 };
                all.extend([Some(form, MANUAL | known), Pause]);
            }
            all.push(On(b"rlig", MANUAL | KNOWN));
            if kind == Kind::Arabic {
                all.push(Pause);
            }
            all.extend([On(b"calt", MANUAL), PauseUnlessReplaced]);
            on(&mut all, &[b"liga", b"clig", b"mset"], MANUAL);
        }
        Kind::Hangul => all.extend([Some(b"ljmo", 0), Some(b"vjmo", 0), Some(b"tjmo", 0)]),
        Kind::Indic => {
            all.push(Step("indic_syllables"));
            on(&mut all, &[b"locl", b"ccmp"], PER_SYLLABLE);
            all.push(Step("indic_arrange"));
            let says = JOINERS | PER_SYLLABLE;
            for name in [
                b"nukt", b"akhn", b"rphf", b"rkrf", b"pref", b"blwf", b"abvf", b"half", b"pstf",
                b"vatu", b"cjct",
            ] {
                let is_picked = matches!(
                    name,
                    b"rphf" | b"pref" | b"blwf" | b"abvf" | b"half" | b"pstf"
                );
                let item = if is_picked { Some } else { On };
                all.extend([item(name, says), Pause]);
            }
            all.extend([Step("indic_settle"), Some(b"init", says)]);
            on(
                &mut all,
                &[b"pres", b"abvs", b"blws", b"psts", b"haln"],
                says,
            );
        }
        Kind::Khmer => {
            all.extend([Step("khmer_syllables"), Step("khmer_arrange")]);
            on(&mut all, &[b"locl", b"ccmp"], PER_SYLLABLE);
            for name in [b"pref", b"blwf", b"abvf", b"pstf", b"cfar"] {
                all.push(Some(name, JOINERS | PER_SYLLABLE));
            }
            all.push(Step("forget"));
            on(&mut all, &[b"pres", b"abvs", b"blws", b"psts"], JOINERS);
        }
        Kind::Myanmar => {
            all.push(Step("myanmar_syllables"));
            on(&mut all, &[b"locl", b"ccmp"], PER_SYLLABLE);
            all.push(Step("myanmar_arrange"));
            for name in [b"rphf", b"pref", b"blwf", b"pstf"] {
                all.extend([On(name, MANUAL | PER_SYLLABLE), Pause]);
            }
            all.push(Step("forget"));
            on(&mut all, &[b"pres", b"abvs", b"blws", b"psts"], MANUAL);
        }
        Kind::Universal => {
            all.push(Step("universal_syllables"));
            on(&mut all, &[b"locl", b"ccmp", b"nukt"], PER_SYLLABLE);
            let says = MANUAL | PER_SYLLABLE;
            all.extend([
                On(b"akhn", says),
                Step("forget_changes"),
                Some(b"rphf", says),
            ]);
            all.extend([
                Step("universal_repha"),
                Step("forget_changes"),
                On(b"pref", says),
            ]);
            all.push(Step("universal_prebase"));
            let forms = [
                b"rkrf", b"abvf", b"blwf", b"half", b"pstf", b"vatu", b"cjct",
            ];
            on(&mut all, &forms, says);
            all.extend([Step("universal_arrange"), Step("forget")]);
            all.extend([b"isol", b"init", b"medi", b"fina"].map(|name| Some(name, 0)));
            all.push(Pause);
            on(
                &mut all,
                &[b"abvs", b"blws", b"haln", b"pres", b"psts"],
                MANUAL,
            );
        }
        _ => {}
    }
    all
}

/// What a style says of features that other text has too.
fn fixed(kind: Kind) -> &'static [(&'static [u8; 4], u32)] {
    match kind {
        // Fonts keep forms of jamo here that are not for all of them.
        Kind::Hangul => &[(b"calt", HORIZONTAL | KEPT_FROM_SOME)],
        Kind::Indic => &[(b"liga", NEVER)],
        Kind::Khmer => &[(b"liga", NEVER), (b"clig", FORCED)],
        _ => &[],
    }
}

/// Features that are on before a style's own.
const FIRST_FEATURES: [&[u8; 4]; 7] = [
    b"frac", b"numr", b"dnom", b"rand", b"trak", b"Harf", b"HARF",
];

/// The same for text to the right and to the left. In other text they are like any other it asks for.
const FIRST_ACROSS: [[&[u8; 4]; 2]; 2] = [[b"ltra", b"ltrm"], [b"rtla", b"rtlm"]];

/// Ways text runs that programs have setups for: to the right, to the left, and down or up.
pub const DOWN: usize = 2;

/// Where substitutions of a feature go: earlier stages all run before later ones.
pub struct Stages {
    of: Vec<(u32, usize)>,
    last: usize,
    /// Stages that end with a step.
    pub steps: Vec<(usize, &'static str)>,
}

impl Stages {
    pub fn stage(&self, name: u32) -> usize {
        let found = self.of.iter().find(|of| of.0 == name);
        found.map_or(self.last, |of| of.1)
    }
    pub fn count(&self) -> usize {
        self.last + 1
    }
}

impl Style {
    /// The style for text a font shapes by passes, which take the script's steps on themselves.
    pub fn untaught(self) -> Self {
        let falls_back = self.asks() & FALLS_BACK != 0;
        let kind = match self.kind {
            Kind::Plain => Kind::Plain,
            _ => Kind::Untaught(falls_back),
        };
        Self {
            kind,
            stretches: false,
            ..self
        }
    }

    /// `is_replaced` is whether the font has the feature contextual forms are replaced by.
    pub fn stages(self, is_replaced: bool, way: usize) -> Stages {
        let mut all = Stages {
            of: vec![(tag(b"rvrn"), 0)],
            last: 1,
            steps: Vec::new(),
        };
        all.of.extend(FIRST_FEATURES.map(|name| (tag(name), 1)));
        let first = FIRST_ACROSS.get(way).into_iter().flatten();
        all.of.extend(first.map(|name| (tag(name), 1)));
        for item in items(self) {
            match item {
                Item::On(name, _) | Item::Some(name, _) => all.of.push((tag(name), all.last)),
                Item::PauseUnlessReplaced if is_replaced => {}
                Item::Pause | Item::PauseUnlessReplaced => all.last += 1,
                Item::Step(step) => {
                    all.steps.push((all.last, step));
                    all.last += 1;
                }
            }
        }
        if self.kind == Kind::Indic {
            all.steps.push((all.last, "forget"));
        }
        all
    }

    /// Features its steps ask the font to try.
    pub fn tested(self) -> &'static [&'static [u8; 4]] {
        match self.kind {
            Kind::Indic => &[b"rphf", b"pref", b"blwf", b"pstf", b"vatu"],
            _ => &[],
        }
    }

    /// Whether the machine can do all it asks for.
    pub fn is_finished(self) -> bool {
        !matches!(self.kind, Kind::Zawgyi)
    }

    /// What it says of each feature it names.
    pub fn features(self) -> Vec<(u32, u32)> {
        let mut all: Vec<(u32, u32)> = fixed(self.kind).iter().map(|f| (tag(f.0), f.1)).collect();
        let mut say = |name: &[u8; 4], says| {
            if all.iter().all(|f| f.0 != tag(name)) {
                all.push((tag(name), says));
            }
        };
        for item in items(self) {
            match item {
                Item::On(name, says) => say(name, ALWAYS | says),
                Item::Some(name, says) => say(name, FOUND | says),
                _ => {}
            }
        }
        DEFAULTS.iter().for_each(|(name, says)| say(name, *says));
        all.sort();
        all
    }

    pub fn is_random(self, name: u32) -> bool {
        let is_random = |f: &(u32, u32)| f.0 == name && f.1 & RANDOM != 0;
        self.features().iter().any(is_random)
    }

    /// Features that take part in plans even when a font does not have them.
    pub fn known(self) -> impl Iterator<Item = u32> {
        let features = self.features().into_iter();
        features.filter(|f| f.1 & KNOWN != 0).map(|f| f.0)
    }

    /// Whether a feature is one whose absence has forms made up.
    pub fn needs(self, name: u32) -> bool {
        self.features()
            .iter()
            .any(|f| f.0 == name && f.1 & NEEDED != 0)
    }

    /// Whether positions come from the font's own table when it lists the script under a tag.
    pub fn trusts_positions(self, listed: Option<u32>) -> bool {
        self.kind != Kind::Hebrew || listed == Some(tag(b"hebr"))
    }

    pub fn asks(self) -> u32 {
        const SYLLABIC: u32 = SPLITS_ALONE | SPLITS_MARKED | COMPOSES;
        const GENERAL: u32 = SPLITS_MARKED | COMPOSES | FLATTENS_LATE | FALLS_BACK;
        let asks = match self.kind {
            Kind::Plain | Kind::Arabic | Kind::Syriac => GENERAL,
            Kind::Hebrew => GENERAL | UNLESS_ANCHORED,
            Kind::Thai => GENERAL & !FALLS_BACK,
            Kind::Hangul => FALLS_BACK,
            Kind::Zawgyi => 0,
            Kind::Untaught(false) => SPLITS_MARKED | COMPOSES,
            Kind::Untaught(true) => SPLITS_MARKED | COMPOSES | FALLS_BACK,
            Kind::Indic | Kind::Khmer => SYLLABIC | KEEPS_MARKS_APART,
            Kind::Myanmar => SYLLABIC | FLATTENS_EARLY,
            Kind::Universal => SYLLABIC | KEEPS_MARKS_APART | FLATTENS_EARLY,
        };
        let is_plain = matches!(self.kind, Kind::Plain) && self.way != BACKWARD;
        asks | if is_plain { IS_PLAIN } else { 0 }
    }

    /// Steps before normalization, once marks are in order, once glyphs have their masks, and once
    /// they have their places.
    pub fn steps(self) -> [Option<&'static str>; 4] {
        let [before, order, masks] = match self.kind {
            Kind::Plain | Kind::Zawgyi | Kind::Untaught(_) => [None; 3],
            Kind::Arabic | Kind::Syriac if self.stretches => {
                [None, Some("arabic_marks"), Some("stretched_forms")]
            }
            Kind::Arabic | Kind::Syriac => [None, Some("arabic_marks"), Some("arabic_forms")],
            Kind::Hebrew => [None, Some("hebrew_marks"), None],
            Kind::Thai => [Some("thai_text"), None, None],
            Kind::Hangul => [Some("hangul_text"), None, Some("hangul_forms")],
            Kind::Indic => [Some("lookalikes"), None, Some("indic_letters")],
            Kind::Khmer | Kind::Myanmar => [None, None, Some("syllabic_letters")],
            Kind::Universal => [Some("lookalikes"), None, Some("universal_letters")],
        };
        [before, order, masks, self.stretches.then_some("stretch")]
    }

    /// Tables of its own ways to split and to compose characters.
    pub fn tables(self) -> [Option<&'static str>; 2] {
        match self.kind {
            Kind::Hebrew => [None, Some("HEBREW_PAIRS")],
            Kind::Indic => [Some("INDIC_SPLITS"), Some("INDIC_PAIRS")],
            Kind::Khmer => [Some("KHMER_SPLITS"), None],
            _ => [None, None],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(name: &[u8; 4]) -> Script {
        all().find(|script| &script.name == name).unwrap()
    }

    /// Forms for the direction of a line come before a script's own only in lines of that direction.
    #[test]
    fn forms_for_a_direction_come_first_in_it_alone() {
        let style = script(b"Phag").style(Some(tag(b"phag")), false);
        for (way, is_first) in [(0, [true, false]), (1, [false, true]), (DOWN, [false; 2])] {
            let stages = style.stages(false, way);
            let own = stages.stage(tag(b"init"));
            let is_before = [b"ltrm", b"rtlm"].map(|name| stages.stage(tag(name)) < own);
            assert_eq!(is_before, is_first);
        }
    }
}
