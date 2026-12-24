//! What the dense path of the Unicode analysis reads of a UTF-16 unit, worked out from its row.

use crate::line_break::*;

/// Classes; 0 is what the scalar path decides.
pub const K_AL: u8 = 1;
pub const K_HL: u8 = 2;
pub const K_NU: u8 = 3;
pub const K_SP: u8 = 4;
pub const K_BA: u8 = 5;
pub const K_HY: u8 = 6;
pub const K_HH: u8 = 7;
pub const K_EX: u8 = 8;
pub const K_IS: u8 = 9;
pub const K_SY: u8 = 10;
pub const K_OP: u8 = 11;
pub const K_CL: u8 = 12;
pub const K_CP: u8 = 13;
pub const K_QU: u8 = 14;
pub const K_PI: u8 = 15;
pub const K_PF: u8 = 16;
pub const K_PR: u8 = 17;
pub const K_PO: u8 = 18;
pub const K_GL: u8 = 19;
pub const K_B2: u8 = 20;
pub const K_HARD: u8 = 21;
pub const K_ID: u8 = 22;
pub const K_NS: u8 = 23;
pub const K_H23: u8 = 24;
pub const K_IN: u8 = 25;
pub const K_BB: u8 = 26;
pub const KERNEL_CLASS_MASK: u8 = 0x1f;
pub const KERNEL_EAST_ASIAN: u8 = 0x20;
/// Letters between which one space starts every lane anew.
pub const KERNEL_RESYNC_LETTER: u8 = 0x40;

/// The script byte is a script below this, and from here on a set of candidates for a neutral unit.
pub const KERNEL_SCRIPT_SET_BASE: u8 = 0x80;
/// The scalar path decides the script.
pub const KERNEL_SCRIPT_COMPLEX: u8 = 0xff;

/// The class of line break classes; the scalar path decides the others.
const CLASSES: [(u8, u8); 27] = [
    (AL, K_AL),
    (HL, K_HL),
    (NU, K_NU),
    (SP, K_SP),
    (BA, K_BA),
    (HY, K_HY),
    (HH, K_HH),
    (EX, K_EX),
    (IS, K_IS),
    (SY, K_SY),
    (OP, K_OP),
    (CL, K_CL),
    (CP, K_CP),
    (QU, K_QU),
    (PR, K_PR),
    (PO, K_PO),
    (GL, K_GL),
    (B2, K_B2),
    (BK, K_HARD),
    (LF, K_HARD),
    (NL, K_HARD),
    (ID, K_ID),
    (NS, K_NS),
    (H2, K_H23),
    (H3, K_H23),
    (IN, K_IN),
    (BB, K_BB),
];

/// Class and script byte, the script above. `set` is the set of extensions, 0 for the script alone.
pub(crate) fn unit(line: u32, script: u8, set: u8, is_neutral: bool) -> u16 {
    let has = |bit: u32| line & bit != 0;
    let class = CLASSES.iter().find(|class| class.0 == line as u8);
    let mut class = class.map_or(0, |class| class.1);
    if class == 0 || has(SCALAR) {
        return (KERNEL_SCRIPT_COMPLEX as u16) << 8;
    }
    if class == K_QU {
        class += has(INITIAL_PUNCTUATION) as u8 + 2 * has(FINAL_PUNCTUATION) as u8;
    }
    if has(EAST_ASIAN) {
        class |= KERNEL_EAST_ASIAN;
    }
    if has(RESYNC_LETTER) {
        class |= KERNEL_RESYNC_LETTER;
    }
    let script = match (set, is_neutral) {
        (0, true) => 0,
        (0, false) if script < KERNEL_SCRIPT_SET_BASE => script,
        (_, true) => KERNEL_SCRIPT_SET_BASE + set - 1,
        _ => KERNEL_SCRIPT_COMPLEX,
    };
    class as u16 | (script as u16) << 8
}
