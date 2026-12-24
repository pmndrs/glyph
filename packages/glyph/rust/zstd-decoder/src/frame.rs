use crate::entropy::{Bits, Fse, Huffman, Reader};
use crate::xxhash::xxh64;

/// How many readable bytes must follow a frame, so that its last bits can be read a word at a time.
pub const INPUT_PADDING: usize = 8;

const MAGIC: u64 = 0xFD2F_B528;
const MAX_BLOCK: usize = 128 * 1024;

/// Most literal runs and matches are at most this long.
const SHORT: usize = 32;

/// How one kind of sequence code is stored: its table limits, its default table, and its extra bits.
struct Codes {
    max_log: u32,
    symbols: usize,
    default_log: u32,
    default_counts: &'static [i16],
}

const LITERAL_LENGTHS: Codes = Codes {
    max_log: 9,
    symbols: 36,
    default_log: 6,
    default_counts: &[
        4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1,
        1, 1, -1, -1, -1, -1,
    ],
};
const OFFSETS: Codes = Codes {
    max_log: 8,
    symbols: 32,
    default_log: 5,
    default_counts: &[
        1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1,
    ],
};
const MATCH_LENGTHS: Codes = Codes {
    max_log: 9,
    symbols: 53,
    default_log: 6,
    default_counts: &[
        1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
        1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1,
    ],
};

/// The base value and extra bits of every length code, whose ranges follow each other from 0.
struct Lengths([(u32, u8); 53]);

impl Lengths {
    const fn new(single: usize, extra: &[u8]) -> Self {
        let mut codes = [(0, 0); 53];
        let mut code = 0;
        let mut base = 0;
        while code < single + extra.len() {
            let bits = if code < single {
                0
            } else {
                extra[code - single]
            };
            codes[code] = (base, bits);
            base += 1 << bits;
            code += 1;
        }
        Self(codes)
    }

    #[inline(always)]
    fn read(&self, code: u8, bits: &mut Bits) -> Option<usize> {
        let (base, extra) = *self.0.get(usize::from(code))?;
        Some(base as usize + bits.take(extra.into())?)
    }
}

static LITERAL_LENGTH: Lengths = Lengths::new(
    16,
    &[
        1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ],
);
/// A match is at least three bytes long, which the table leaves out.
static MATCH_LENGTH: Lengths = Lengths::new(
    32,
    &[
        1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ],
);

/// Everything one frame's blocks keep between them.
pub struct Decoder {
    huffman: Huffman,
    literal_lengths: Fse,
    offsets: Fse,
    match_lengths: Fse,
    /// Whether an earlier block has set the three tables above.
    has_tables: bool,
    /// Unpacks the lengths of a Huffman tree's codes.
    weights: Fse,
    recent: Recent,
    literals: [u8; MAX_BLOCK],
}

impl Decoder {
    pub const NEW: Self = Self {
        huffman: Huffman::NEW,
        literal_lengths: Fse::NEW,
        offsets: Fse::NEW,
        match_lengths: Fse::NEW,
        has_tables: false,
        weights: Fse::NEW,
        recent: Recent([1, 4, 8]),
        literals: [0; MAX_BLOCK],
    };

    /// Decodes the one frame in `input`, which [`INPUT_PADDING`] more bytes follow, and returns `None` unless it
    /// holds exactly `output.len()` bytes. A decoder serves one frame.
    pub fn decode(&mut self, input: &[u8], output: &mut [u8]) -> Option<()> {
        let mut input = Reader::new(input, input.len().checked_sub(INPUT_PADDING)?);
        if input.integer(4)? != MAGIC {
            return None;
        }
        let descriptor = input.integer(1)?;
        // A reserved bit, and the size of a dictionary's id.
        if descriptor & 0b1011 != 0 {
            return None;
        }
        let single_segment = descriptor & 0x20 != 0;
        if !single_segment {
            // The window's size, which the whole output exceeds or equals.
            input.integer(1)?;
        }
        let (size, base) = match descriptor >> 6 {
            0 => (single_segment.into(), 0),
            1 => (2, 256),
            2 => (4, 0),
            _ => (8, 0),
        };
        if size != 0 && input.integer(size)?.checked_add(base)? != output.len() as u64 {
            return None;
        }
        let mut at = 0;
        loop {
            let header = input.integer(3)? as usize;
            let size = header >> 3;
            if size > MAX_BLOCK {
                return None;
            }
            match header >> 1 & 3 {
                0 => {
                    let block = output.get_mut(at..)?.get_mut(..size)?;
                    block.copy_from_slice(input.split(size)?.bytes()?);
                    at += size;
                }
                1 => {
                    let block = output.get_mut(at..)?.get_mut(..size)?;
                    block.fill(input.integer(1)? as u8);
                    at += size;
                }
                2 => at = self.block(input.split(size)?, output, at)?,
                _ => return None,
            }
            if header & 1 != 0 {
                break;
            }
        }
        if descriptor & 4 != 0 && input.integer(4)? != xxh64(output) & 0xFFFF_FFFF {
            return None;
        }
        (at == output.len() && input.length == 0).then_some(())
    }

    /// Decodes a compressed block to `output[at..]` and returns where it ends.
    fn block(&mut self, mut input: Reader, output: &mut [u8], mut at: usize) -> Option<usize> {
        let mut literals = read_literals(
            &mut input,
            &mut self.huffman,
            &mut self.weights,
            &mut self.literals,
        )?;
        let mut count = input.integer(1)? as usize;
        if count == 255 {
            count = input.integer(2)? as usize + 0x7F00;
        } else if count > 127 {
            count = ((count - 128) << 8) + input.integer(1)? as usize;
        }
        if count > 0 {
            let modes = input.integer(1)?;
            if modes & 3 != 0 {
                return None;
            }
            for (table, codes, mode) in [
                (&mut self.literal_lengths, &LITERAL_LENGTHS, modes >> 6),
                (&mut self.offsets, &OFFSETS, modes >> 4 & 3),
                (&mut self.match_lengths, &MATCH_LENGTHS, modes >> 2 & 3),
            ] {
                match mode {
                    0 => table.build(codes.default_counts, codes.default_log)?,
                    1 => {
                        let symbol = input.integer(1)? as u8;
                        if usize::from(symbol) >= codes.symbols {
                            return None;
                        }
                        table.repeat_symbol(symbol);
                    }
                    2 => table.describe(&mut input, codes.max_log, codes.symbols)?,
                    _ if self.has_tables => {}
                    _ => return None,
                }
            }
            self.has_tables = true;

            let mut bits = input.bits()?;
            let mut literal_length = self.literal_lengths.start(&mut bits)?;
            let mut offset = self.offsets.start(&mut bits)?;
            let mut match_length = self.match_lengths.start(&mut bits)?;
            loop {
                let code = u32::from(self.offsets.symbol(offset));
                let stored = (1 << code) + bits.take(code)?;
                let matched =
                    MATCH_LENGTH.read(self.match_lengths.symbol(match_length), &mut bits)? + 3;
                let copied =
                    LITERAL_LENGTH.read(self.literal_lengths.symbol(literal_length), &mut bits)?;
                at = append(output, at, literals.split(copied)?)?;
                at = repeat(
                    output,
                    at,
                    self.recent.resolve(stored, copied == 0),
                    matched,
                )?;
                count -= 1;
                if count == 0 {
                    break;
                }
                literal_length = self.literal_lengths.next(literal_length, &mut bits)?;
                match_length = self.match_lengths.next(match_length, &mut bits)?;
                offset = self.offsets.next(offset, &mut bits)?;
            }
            if !bits.is_empty() {
                return None;
            }
        } else if input.length != 0 {
            return None;
        }
        append(output, at, literals)
    }
}

/// The last three match distances, newest first.
struct Recent([usize; 3]);

impl Recent {
    /// The distance a stored offset stands for: itself less three, or one of the last three distances.
    #[inline(always)]
    fn resolve(&mut self, stored: usize, no_literals: bool) -> usize {
        let [first, second, third] = self.0;
        // After no literals the last distance would only have made the match before longer, so it is not a choice.
        let choice = stored - 1 + usize::from(no_literals);
        let distance = match choice {
            _ if stored > 3 => stored - 3,
            0 => return first,
            1 => {
                self.0 = [second, first, third];
                return second;
            }
            2 => third,
            // Zero in a malformed frame, which `repeat` refuses.
            _ => first - 1,
        };
        self.0 = [distance, first, second];
        distance
    }
}

/// Reads the literals of a block: bytes of the frame as they are, or decoded into `buffer`.
fn read_literals<'a: 'b, 'b>(
    input: &mut Reader<'a>,
    huffman: &mut Huffman,
    weights: &mut Fse,
    buffer: &'b mut [u8; MAX_BLOCK],
) -> Option<Reader<'b>> {
    let first = input.integer(1)?;
    let (kind, format) = (first & 3, first >> 2 & 3);
    if kind < 2 {
        let size = match format {
            1 => input.integer(1)? << 4 | first >> 4,
            3 => input.integer(2)? << 4 | first >> 4,
            _ => first >> 3,
        } as usize;
        if kind == 0 {
            return input.split(size);
        }
        buffer.get_mut(..size)?.fill(input.integer(1)? as u8);
        return Some(Reader::new(buffer, size));
    }
    let (extra, width) = [(2, 10), (2, 10), (3, 14), (4, 18)][format as usize];
    let sizes = input.integer(extra)? << 4 | first >> 4;
    let size = (sizes & ((1 << width) - 1)) as usize;
    let mut input = input.split((sizes >> width) as usize)?;
    if kind == 2 {
        huffman.describe(&mut input, weights)?;
    }
    let mut output = buffer.get_mut(..size)?;
    if format != 0 {
        let mut lengths = input.split(6)?;
        for _ in 0..3 {
            let (quarter, rest) = output.split_at_mut_checked(size.div_ceil(4))?;
            huffman.decode(input.split(lengths.integer(2)? as usize)?, quarter)?;
            output = rest;
        }
    }
    huffman.decode(input, output)?;
    Some(Reader::new(buffer, size))
}

/// Copies `literals` to `output[at..]` and returns where they end.
#[inline(always)]
fn append(output: &mut [u8], at: usize, literals: Reader) -> Option<usize> {
    let length = literals.length;
    let output = output.get_mut(at..)?;
    match (output.first_chunk_mut::<SHORT>(), literals.first_chunk()) {
        // A constant length copies without a call. The bytes after it are written again later.
        (Some(output), Some(literals)) if length <= SHORT => *output = *literals,
        _ => output.get_mut(..length)?.copy_from_slice(literals.bytes()?),
    }
    Some(at + length)
}

/// Copies `length` bytes from `distance` before `output[at..]`, which may overlap them, and returns where they end.
#[inline(always)]
fn repeat(output: &mut [u8], mut at: usize, distance: usize, length: usize) -> Option<usize> {
    let from = at.checked_sub(distance)?;
    let end = at + length;
    if distance == 0 || end > output.len() {
        return None;
    }
    if length <= SHORT && distance >= length && at + SHORT <= output.len() {
        output.copy_within(from..from + SHORT, at);
        return Some(end);
    }
    while at < end {
        // What is copied so far repeats the match, so each pass can copy twice as much.
        let count = (at - from).min(end - at);
        output.copy_within(from..from + count, at);
        at += count;
    }
    Some(end)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [`text`] from libzstd 1.5.7 at level 19 with a checksum: four Huffman streams under an FSE-coded tree, an
    /// FSE table of offsets, and the default tables of both lengths.
    const FRAME: [u8; 245] = [
        40, 181, 47, 253, 100, 140, 2, 61, 7, 0, 102, 16, 35, 16, 192, 167, 3, 96, 75, 150, 186, 9,
        73, 34, 119, 115, 85, 85, 157, 27, 30, 0, 31, 0, 27, 0, 79, 12, 108, 151, 147, 189, 153,
        207, 71, 114, 56, 22, 234, 96, 64, 185, 67, 174, 115, 255, 20, 78, 251, 181, 20, 154, 206,
        21, 124, 195, 87, 254, 212, 175, 0, 83, 167, 11, 52, 220, 58, 101, 119, 187, 180, 97, 215,
        177, 65, 122, 103, 214, 231, 13, 209, 49, 87, 229, 64, 146, 82, 51, 176, 252, 104, 223,
        127, 11, 0, 154, 95, 252, 216, 252, 218, 239, 120, 12, 182, 50, 79, 94, 60, 175, 26, 69, 8,
        14, 55, 182, 203, 203, 228, 221, 217, 72, 24, 162, 173, 30, 76, 101, 154, 73, 227, 219, 24,
        82, 125, 159, 182, 117, 248, 187, 204, 166, 21, 39, 32, 48, 70, 164, 62, 144, 22, 131, 66,
        196, 14, 203, 57, 220, 26, 84, 78, 39, 31, 145, 6, 137, 200, 192, 124, 235, 213, 141, 155,
        174, 40, 3, 180, 147, 85, 16, 202, 251, 134, 39, 40, 68, 112, 122, 153, 101, 184, 184, 70,
        104, 10, 40, 144, 73, 182, 155, 203, 9, 55, 100, 232, 21, 251, 100, 198, 86, 131, 132, 136,
        53, 86, 126, 240, 85, 228, 144, 58, 159, 49, 172, 132, 228, 233, 0, 62, 120, 6, 187, 34,
        83, 246,
    ];

    fn text() -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut state = 1_u32;
        while bytes.len() < 900 {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            if bytes.len() >= 64 && state >> 29 == 0 {
                for _ in 0..8 + (state >> 8 & 15) {
                    bytes.push(bytes[bytes.len() - 16 - (state >> 16 & 31) as usize]);
                }
            } else {
                bytes.push((97 + (state >> 24 & 3) * (state >> 20 & 7)) as u8);
            }
        }
        bytes
    }

    fn decode(frame: &[u8], length: usize) -> Option<Vec<u8>> {
        let mut input = frame.to_vec();
        input.extend([0; INPUT_PADDING]);
        let mut output = vec![0; length];
        let mut decoder = Decoder::NEW;
        decoder.decode(&input, &mut output).map(|()| output)
    }

    #[test]
    fn decodes_exactly_the_declared_size() {
        let expected = text();
        assert_eq!(decode(&FRAME, expected.len()), Some(expected.clone()));
        for length in [0, 1, expected.len() - 1, expected.len() + 1] {
            assert_eq!(decode(&FRAME, length), None);
        }
        assert_eq!(decode(&[], 0), None);
        assert_eq!(decode(&[&FRAME[..], &[0]].concat(), expected.len()), None);
        assert_eq!(decode(&[FRAME, FRAME].concat(), expected.len()), None);
    }

    /// Debug assertions are on here, so this also proves that no input makes the arithmetic wrap.
    #[test]
    fn refuses_every_cut_and_every_changed_byte() {
        let expected = text();
        let length = expected.len();
        for end in 0..FRAME.len() {
            assert_eq!(decode(&FRAME[..end], length), None, "cut at {end}");
        }
        for index in 0..FRAME.len() {
            for flip in 1..=255 {
                let mut frame = FRAME;
                frame[index] ^= flip;
                let decoded = decode(&frame, length);
                // Some bits carry nothing, such as the padding after a table.
                assert!(
                    decoded.is_none_or(|bytes| bytes == expected),
                    "byte {index} ^ {flip}"
                );
            }
        }
    }

    /// A frame without a checksum or a size, made of blocks: whether it is the last, its kind, its size and its bytes.
    fn frame(blocks: &[(u32, u32, usize, &[u8])]) -> Vec<u8> {
        let mut frame = vec![40, 181, 47, 253, 0, 0];
        for &(last, kind, size, bytes) in blocks {
            frame.extend(&(last | kind << 1 | (size as u32) << 3).to_le_bytes()[..3]);
            frame.extend(bytes);
        }
        frame
    }

    /// Nothing but the rule itself notices these: each frame has no checksum and stands next to a valid one.
    #[test]
    fn refuses_what_the_format_forbids() {
        // Each block copies three bytes from four back: no literals, one sequence, its tables, and its bits.
        let copy = |block: &[u8]| {
            let bytes = frame(&[(0, 0, 4, b"abcd"), (1, 2, block.len(), block)]);
            decode(&bytes, 7)
        };
        let copied = Some(b"abcdabc".to_vec());
        assert_eq!(copy(&[0, 1, 0x54, 0, 0, 0, 0b1]), copied);
        assert_eq!(copy(&[0, 1, 0x54, 0, 0, 0, 0b10]), None, "an unread bit");
        assert_eq!(copy(&[0, 1, 0x54, 0, 1, 0, 0b11]), None, "distance 0");
        assert_eq!(copy(&[0, 1, 0x55, 0, 0, 0, 0b1]), None, "a reserved bit");
        assert_eq!(copy(&[0, 1, 0xFC, 0b1]), None, "no table to repeat");
        // Offset tables of 256 and 512 states.
        assert_eq!(copy(&[0, 1, 0x64, 0, 0xF3, 0x1F, 0, 0, 1]), copied);
        assert_eq!(copy(&[0, 1, 0x64, 0, 0xF4, 0x3F, 0, 0, 2]), None);

        // Each block is literals under a Huffman tree of two or three symbols, and no sequences.
        let literals = |size: usize, tree: [u8; 2], bits: u8| {
            let [low, middle, high, _] = (2 | (size as u32) << 4 | 3 << 14).to_le_bytes();
            let block = [low, middle, high, tree[0], tree[1], bits, 0];
            decode(&frame(&[(1, 2, block.len(), &block)]), size)
        };
        assert_eq!(literals(3, [128, 0x10], 0b1010), Some(vec![0, 1, 0]));
        assert_eq!(literals(3, [128, 0x10], 0b10100), None, "an unread bit");
        assert_eq!(literals(1, [129, 0x31], 0b11), None, "an incomplete tree");

        let run = |size| decode(&frame(&[(1, 1, size, &[7])]), size);
        assert_eq!(run(MAX_BLOCK), Some(vec![7; MAX_BLOCK]));
        assert_eq!(run(MAX_BLOCK + 1), None);
        assert_eq!(
            decode(&frame(&[(1, 3, 0, &[])]), 0),
            None,
            "a reserved block"
        );

        // The same block after other headers: a size of one or two bytes, a dictionary's id, and a reserved bit.
        let header =
            |descriptor, size| decode(&[40, 181, 47, 253, descriptor, size, 11, 0, 0, 7], 1);
        assert_eq!(header(0x20, 1), Some(vec![7]));
        assert_eq!(header(0x20, 2), None, "another size");
        assert_eq!(header(0x21, 1), None, "a dictionary");
        assert_eq!(header(0x28, 1), None, "a reserved bit");
    }

    #[test]
    fn hashes_every_kind_of_tail() {
        let bytes: Vec<u8> = (0..101).collect();
        let hashes = [0, 1, 4, 8, 31, 32, 101].map(|length| xxh64(&bytes[..length]) as u32);
        assert_eq!(
            hashes,
            [
                0x51d8e999, 0xdb052768, 0x4453cc1e, 0x14b81b8d, 0x9b4d8ee1, 0x16ff32b4, 0x5f85381e
            ]
        );
    }
}
