//! XXH64 with seed 0, whose low half is a frame's content checksum.

const P1: u64 = 0x9E37_79B1_85EB_CA87;
const P2: u64 = 0xC2B2_AE3D_27D4_EB4F;
const P3: u64 = 0x1656_67B1_9E37_79F9;
const P4: u64 = 0x85EB_CA77_C2B2_AE63;
const P5: u64 = 0x27D4_EB2F_1656_67C5;

fn round(lane: u64, word: u64) -> u64 {
    lane.wrapping_add(word.wrapping_mul(P2))
        .rotate_left(31)
        .wrapping_mul(P1)
}

pub fn xxh64(bytes: &[u8]) -> u64 {
    let mut lanes = [P1.wrapping_add(P2), P2, 0, P1.wrapping_neg()];
    let (words, tail) = bytes.as_chunks::<8>();
    let (stripes, words) = words.as_chunks::<4>();
    for stripe in stripes {
        for (lane, word) in lanes.iter_mut().zip(stripe) {
            *lane = round(*lane, u64::from_le_bytes(*word));
        }
    }
    let mut hash = P5;
    if !stripes.is_empty() {
        hash = 0;
        for (lane, turn) in lanes.iter().zip([1, 7, 12, 18]) {
            hash = hash.wrapping_add(lane.rotate_left(turn));
        }
        for lane in lanes {
            hash = (hash ^ round(0, lane)).wrapping_mul(P1).wrapping_add(P4);
        }
    }
    hash = hash.wrapping_add(bytes.len() as u64);
    let mut mix = |word: u64, turn, multiply, add| {
        hash = (hash ^ word)
            .rotate_left(turn)
            .wrapping_mul(multiply)
            .wrapping_add(add);
    };
    for word in words {
        mix(round(0, u64::from_le_bytes(*word)), 27, P1, P4);
    }
    let (half, tail) = tail.as_chunks::<4>();
    for word in half {
        mix(
            u64::from(u32::from_le_bytes(*word)).wrapping_mul(P1),
            23,
            P2,
            P3,
        );
    }
    for &byte in tail {
        mix(u64::from(byte).wrapping_mul(P5), 11, P1, 0);
    }
    hash = (hash ^ (hash >> 33)).wrapping_mul(P2);
    hash = (hash ^ (hash >> 29)).wrapping_mul(P3);
    hash ^ (hash >> 32)
}
