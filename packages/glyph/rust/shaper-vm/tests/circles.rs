//! Every mark without a letter gets a dotted circle, however far the last one is. HarfBuzz numbers
//! syllables from 1 to 15 over and over and leaves some out: harfbuzz/harfrust issues 743 and 746.

use pmndrs_glyph_shaper_vm::compiler::{program::compile, FontRef, Options};
use pmndrs_glyph_shaper_vm::program::{self, Direction, Plan, Program, Run, Text};

/// Glyph, cluster, flags, advance and offsets.
type Shaped = (u16, u32, u8, [i32; 3]);

/// Shapes a part of the text, which sees what is around it.
fn shape(p: &Program, plan: &Plan, t: &[u16], part: std::ops::Range<usize>) -> Vec<Shaped> {
    let text = Text {
        units: [&t[part.clone()], &[]],
        first_cluster: part.start as u32,
        starts: &[],
        around: [&t[..part.start], &t[part.end..]],
        ranges: &[],
        flags: 0x140 | u32::from(part.start == 0) | u32::from(part.end == t.len()) << 1,
        level: 1,
    };
    let mut run = Run::default();
    program::shape(p, plan, &text, &mut run).unwrap();
    let all = run.glyphs().iter().zip(run.positions());
    all.map(|(g, at)| {
        let places = [at.advance[0], at.offset[0], at.offset[1]];
        (g.glyph(), g.cluster, g.flags(), places)
    })
    .collect()
}

fn units(t: &str) -> Vec<u16> {
    t.encode_utf16().collect()
}

fn devanagari() -> (Program, Plan) {
    let bytes = std::fs::read(
        "../../../../benches/fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf",
    )
    .unwrap();
    let p = Program::new(&compile(&FontRef::new(&bytes).unwrap(), Options::default()).unwrap())
        .unwrap();
    let plan = Plan::new(
        &p,
        Direction::LeftToRight,
        u32::from_be_bytes(*b"Deva"),
        &[],
        &[],
    )
    .unwrap();
    (p, plan)
}

#[test]
fn a_mark_without_a_letter_always_gets_a_circle() {
    let (p, plan) = devanagari();
    let glyphs = |t: &str| {
        let t = units(t);
        shape(&p, &plan, &t, 0..t.len()).into_iter().map(|g| g.0)
    };
    let circle = glyphs("\u{25CC}").next().unwrap();
    let count = |t: &str| glyphs(t).filter(|g| *g == circle).count();
    // A mark that starts the text gets its circle by another rule, so a space does.
    for gap in 0..64 {
        for mark in ["\u{93F}", "\u{94D}", "\u{940}"] {
            let one = format!(" {mark}{} {mark}", "\u{915}".repeat(gap));
            assert_eq!(count(&one), 2, "{mark:?} gap {gap}");
            assert_eq!(
                count(&format!("{mark} ").repeat(gap + 1)),
                gap + 1,
                "{mark:?} row {gap}"
            );
        }
    }
}

/// An edit shapes a window of the new text and keeps the glyphs of the old text around it, where the
/// flags of both allow. The circles are those of the new text shaped at once.
#[test]
fn an_edit_between_marks_without_letters_keeps_their_circles() {
    const CONCAT: u8 = 2;
    let (p, plan) = devanagari();
    for mark in ["\u{93F}", "\u{94D}", "\u{940}"] {
        // Digits are syllables that join. With the space, the marks are 15 or 30 syllables apart before or after the edit.
        for (gap, after) in [(13, 14), (14, 13), (14, 15), (15, 14), (28, 29), (29, 28)] {
            let text = |gap| units(&format!(" {mark}{} {mark}", "\u{966}".repeat(gap)));
            let (old, new) = (text(gap), text(after));
            let by = new.len() as i32 - old.len() as i32;
            let kept = shape(&p, &plan, &old, 0..old.len());
            let fresh = shape(&p, &plan, &new, 0..new.len());
            let mut joined = 0;
            let bare = |all: &[Shaped]| all.iter().map(|g| (g.0, g.1, g.3)).collect::<Vec<_>>();
            for start in 0..=gap.min(after) / 2 {
                for end in new.len() - gap.min(after) / 2..=new.len() {
                    let window = shape(&p, &plan, &new, start..end);
                    let old_end = (end as i32 - by) as u32;
                    let holds = |all: &[Shaped], at: u32| {
                        let mut here = all.iter().filter(|g| g.1 == at).peekable();
                        here.peek().is_some() && here.all(|g| g.2 & CONCAT == 0)
                    };
                    let starts =
                        start == 0 || holds(&kept, start as u32) && holds(&window, start as u32);
                    if !starts || end < new.len() && !holds(&kept, old_end) {
                        continue;
                    }
                    let mut all: Vec<Shaped> = kept.clone();
                    all.retain(|g| g.1 < start as u32);
                    all.extend(window);
                    let rest = kept.iter().filter(|g| end < new.len() && g.1 >= old_end);
                    all.extend(rest.map(|g| (g.0, (g.1 as i32 + by) as u32, g.2, g.3)));
                    assert_eq!(
                        bare(&all),
                        bare(&fresh),
                        "{mark:?} {gap} to {after}, {start}..{end}"
                    );
                    joined += usize::from(start > 0 && end < new.len());
                }
            }
            assert!(joined > 0, "{mark:?} {gap} to {after}");
        }
    }
}
