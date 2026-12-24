//! Runs the layout oracle's quick tier: every quick case against the frozen reference set, and
//! the seeded differential against cold layout. `cargo test --release --features oracle --test
//! layout_oracle`; the full tier is `layout-oracle check --tier full`.

use std::{process::Command, thread};

fn oracle(arguments: &[&str]) -> String {
    let output = Command::new(env!("CARGO_BIN_EXE_layout-oracle"))
        .args(arguments)
        .output()
        .expect("run layout-oracle");
    let report = String::from_utf8_lossy(&output.stdout).into_owned();
    assert!(
        output.status.success(),
        "layout oracle quick tier failed:\n{report}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    report
}

/// The cases are independent, so each core runs its own share of them.
#[test]
fn quick_tier_equals_the_frozen_reference_and_cold_layout() {
    let listed = oracle(&["list", "--tier", "quick"]);
    let names: Vec<&str> = listed
        .lines()
        .skip(1)
        .filter_map(|line| line.split_whitespace().next())
        .collect();
    assert!(
        names.len() > 100,
        "a pass with nothing checked is not a pass"
    );
    let shards = thread::available_parallelism().map_or(1, usize::from);
    thread::scope(|scope| {
        for shard in 0..shards {
            let share: Vec<&str> = names.iter().skip(shard).step_by(shards).copied().collect();
            if share.is_empty() {
                continue;
            }
            scope.spawn(move || {
                let mut arguments = vec!["check", "--tier", "quick"];
                for name in &share {
                    arguments.extend(["--case", name]);
                }
                let report = oracle(&arguments);
                // A pass with nothing compared is not a pass.
                let all = format!("{} cases equal, 0 differ, 0 skipped", share.len());
                assert!(report.contains(&all), "{report}");
            });
        }
    });
}
