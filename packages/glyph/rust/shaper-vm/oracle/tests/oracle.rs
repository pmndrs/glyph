//! The frozen results are what the library gives, and each option reaches it. Without the library
//! only the frozen files are read.

use pmndrs_glyph_harfbuzz_oracle::*;

fn has_library() -> bool {
    library()
        .map_err(|e| eprintln!("not compared: {e}"))
        .is_ok()
}

#[test]
fn frozen_results_are_the_librarys() {
    let live = has_library();
    let all = frozen::all().unwrap();
    assert!(all.len() == 17 && all.iter().all(|f| f.cases.len() >= 90));
    for file in &all {
        let font = live.then(|| Font::new(&file.data, 0).unwrap());
        for (request, glyphs) in &file.cases {
            assert_eq!(request, &Request::from_json(&request.to_json()).unwrap());
            if let Some(font) = &font {
                assert_eq!(
                    glyphs,
                    &font.shape(request),
                    "{}: {}",
                    file.font,
                    request.to_json()
                );
            }
        }
    }
}

#[test]
fn options_reach_the_library() {
    if !has_library() {
        return;
    }
    let all = frozen::all().unwrap();
    let data = |name: &str| &all.iter().find(|f| f.font.contains(name)).unwrap().data;
    let amiri = Font::new(data("Amiri-Regular"), 0).unwrap();
    let ids = |font: &Font, r: &Request| font.shape(r).iter().map(|g| g.id).collect::<Vec<_>>();

    // Context joins the letter to its neighbours, and clusters count from the start of the text.
    let mut r = Request::new("ببب", RTL, *b"Arab");
    r.item = 1..2;
    let inside = amiri.shape(&r);
    assert!(inside.iter().all(|g| g.cluster == 1));
    assert_ne!(
        ids(&amiri, &r),
        ids(&amiri, &Request::new("ب", RTL, *b"Arab"))
    );

    // A feature over a part, a language, a direction.
    let inter = Font::new(data("Inter-Regular"), 0).unwrap();
    let plain = Request::new("1234", LTR, *b"Latn");
    let mut part = plain.clone();
    part.features.push(Feature::ranged(*b"tnum", 1, 1, 3));
    let (a, b) = (ids(&inter, &plain), ids(&inter, &part));
    assert_eq!((a[0], a[3]), (b[0], b[3]));
    assert_ne!(a[1], b[1]);
    let cjk = Font::new(data("CJKjp-Regular"), 0).unwrap();
    let plain = Request::new("骨", LTR, *b"Hani");
    let mut chinese = plain.clone();
    chinese.language = Some("zh-Hans".into());
    assert_ne!(ids(&cjk, &plain), ids(&cjk, &chinese));
    chinese.language = Some(language_of(*b"ZHS "));
    assert_ne!(ids(&cjk, &plain), ids(&cjk, &chinese));
    assert_eq!(
        cjk.shape(&Request::new("骨", TTB, *b"Hani"))[0].advance,
        (0, -1000)
    );

    // Unsafe to concatenate only when it is asked for.
    let mut quiet = Request::new("ببب", RTL, *b"Arab");
    assert!(amiri
        .shape(&quiet)
        .iter()
        .any(|g| g.flags & Glyph::UNSAFE_TO_CONCAT != 0));
    quiet.flags = 3;
    assert!(amiri
        .shape(&quiet)
        .iter()
        .all(|g| g.flags & Glyph::UNSAFE_TO_CONCAT == 0));

    assert!(Font::new(data("Amiri-Regular"), 1).is_err());
}

#[test]
fn text_form_reads_back() {
    let glyph = Glyph {
        id: 7,
        cluster: 2,
        flags: 3,
        advance: (0, -1000),
        offset: (-500, 880),
    };
    let glyphs = [
        glyph,
        Glyph {
            advance: (612, 0),
            offset: (0, 0),
            ..glyph
        },
    ];
    assert_eq!(write(&glyphs), "7=2@-500,880+0,-1000#3|7=2+612#3");
    assert_eq!(read(&write(&glyphs)).unwrap(), glyphs);
}

#[test]
fn flags_may_be_more_but_not_fewer() {
    let glyph = |flags| Glyph {
        id: 1,
        flags,
        ..Default::default()
    };
    assert_eq!(compare(&[glyph(0)], &[glyph(4)]), Ok(Extra::default()));
    assert_eq!(
        compare(&[glyph(2)], &[glyph(3)]),
        Ok(Extra {
            to_break: 1,
            to_concat: 0
        })
    );
    assert!(compare(&[glyph(3)], &[glyph(2)])
        .unwrap_err()
        .starts_with("missing unsafe-to-break at 0"));
    assert!(compare(&[glyph(0)], &[])
        .unwrap_err()
        .starts_with("number of glyphs at 0"));
}

#[test]
fn threads_share_a_font() {
    if !has_library() {
        return;
    }
    for file in &frozen::all().unwrap()[..3] {
        let font = Font::new(&file.data, 0).unwrap();
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    file.cases
                        .iter()
                        .for_each(|(r, glyphs)| assert_eq!(glyphs, &font.shape(r)))
                });
            }
        });
    }
}
