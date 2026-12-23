//! The bit streams and the two entropy codes of a compressed block: FSE and Huffman.

/// Eight little-endian bytes at `at`. Everything that reads bits loads whole words, so a frame is followed by
/// padding; see [`crate::INPUT_PADDING`].
fn word(bytes: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(*bytes.get(at..)?.first_chunk()?))
}

/// The unread part of a section: its next `length` bytes, then whatever follows them in the input.
#[derive(Clone, Copy)]
pub struct Reader<'a> {
    bytes: &'a [u8],
    pub length: usize,
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8], length: usize) -> Self {
        Self { bytes, length }
    }

    /// Passes over `count` bytes and returns them as a section of their own.
    pub fn split(&mut self, count: usize) -> Option<Self> {
        self.length = self.length.checked_sub(count)?;
        let taken = Self::new(self.bytes, count);
        self.bytes = self.bytes.get(count..)?;
        Some(taken)
    }

    /// The next `count` bytes, at most eight, as a little-endian integer.
    pub fn integer(&mut self, count: usize) -> Option<u64> {
        let value = word(self.split(count)?.bytes, 0)?;
        Some(if count < 8 {
            value & ((1 << (count * 8)) - 1)
        } else {
            value
        })
    }

    pub fn bytes(self) -> Option<&'a [u8]> {
        self.bytes.get(..self.length)
    }

    /// The next `N` bytes, whether or not they are all of this section.
    #[inline(always)]
    pub fn first_chunk<const N: usize>(&self) -> Option<&'a [u8; N]> {
        self.bytes.first_chunk()
    }

    /// The whole section as a bit stream, which is read from its last bit to its first.
    pub fn bits(self) -> Option<Bits<'a>> {
        let last = self.length.checked_sub(1)?;
        Some(Bits {
            bytes: self.bytes,
            // The highest set bit of the last byte only marks where the stream ends.
            position: last * 8 + self.bytes.get(last)?.checked_ilog2()? as usize,
        })
    }
}

pub struct Bits<'a> {
    bytes: &'a [u8],
    /// How many bits are unread.
    position: usize,
}

impl Bits<'_> {
    /// The next `count` bits, at most 32, or `None` when fewer remain.
    #[inline(always)]
    pub fn take(&mut self, count: u32) -> Option<usize> {
        self.position = self.position.checked_sub(count as usize)?;
        let value = word(self.bytes, self.position >> 3)? >> (self.position & 7);
        Some((value & ((1 << count) - 1)) as usize)
    }

    /// At least the next 56 bits, from the top of the word down, with zeros below the start of the stream.
    #[inline(always)]
    fn peek(&self) -> Option<u64> {
        let from = self.position.saturating_sub(56) >> 3;
        let unused = 64 - (self.position - from * 8) as u32;
        Some(word(self.bytes, from)?.checked_shl(unused).unwrap_or(0))
    }

    pub fn is_empty(&self) -> bool {
        self.position == 0
    }
}

/// One state of an FSE table: the symbol it stands for, and the next state as `base` plus `bits` bits.
#[derive(Clone, Copy)]
struct State {
    base: u16,
    symbol: u8,
    bits: u8,
}

pub struct Fse {
    log: u32,
    states: [State; 512],
}

impl Fse {
    const MAX_SYMBOLS: usize = 53;

    pub const NEW: Self = Self {
        log: 0,
        states: [State {
            base: 0,
            symbol: 0,
            bits: 0,
        }; 512],
    };

    /// The table with one state, which reads no bits.
    pub fn repeat_symbol(&mut self, symbol: u8) {
        self.log = 0;
        self.states[0] = State {
            base: 0,
            symbol,
            bits: 0,
        };
    }

    /// Builds the table for `counts`, whose sizes add up to `1 << log`. A count of -1 is a symbol rarer than one
    /// state.
    pub fn build(&mut self, counts: &[i16], log: u32) -> Option<()> {
        let size = 1 << log;
        let states = self.states.get_mut(..size)?;
        self.log = log;
        let mut next = [0; Self::MAX_SYMBOLS];
        let mut high = size;
        for ((symbol, &count), next) in (0..).zip(counts).zip(&mut next) {
            *next = count.unsigned_abs();
            if count < 0 {
                high -= 1;
                states.get_mut(high)?.symbol = symbol;
            }
        }
        let mut at = 0;
        for (symbol, &count) in (0..).zip(counts) {
            for _ in 0..count {
                states.get_mut(at)?.symbol = symbol;
                loop {
                    at = (at + (size >> 1) + (size >> 3) + 3) & (size - 1);
                    if at < high {
                        break;
                    }
                }
            }
        }
        for state in states {
            let next = next.get_mut(usize::from(state.symbol))?;
            let bits = log - next.checked_ilog2()?;
            state.bits = bits as u8;
            state.base = (*next << bits) - size as u16;
            *next += 1;
        }
        Some(())
    }

    /// Reads a table description, for at most `symbols` symbols.
    pub fn describe(&mut self, input: &mut Reader, max_log: u32, symbols: usize) -> Option<()> {
        let bits = |position: usize| Some(word(input.bytes, position >> 3)? >> (position & 7));
        let log = (bits(0)? & 15) as u32 + 5;
        if log > max_log {
            return None;
        }
        let mut counts = [0; Self::MAX_SYMBOLS];
        let mut position = 4;
        let mut symbol = 0;
        let mut remaining = 1_i32 << log;
        while remaining > 0 {
            // A count is 0 to `remaining`, stored plus one. The smallest values take one bit less than the others.
            let width = (remaining + 1).ilog2();
            let short = (2 << width) - 2 - remaining;
            let value = bits(position)? as i32 & ((2 << width) - 1);
            let low = value & ((1 << width) - 1);
            position += width as usize;
            let stored = if low < short {
                low
            } else {
                position += 1;
                if value == low { low } else { value - short }
            };
            let count = stored - 1;
            remaining -= count.abs();
            *counts.get_mut(..symbols)?.get_mut(symbol)? = count as i16;
            symbol += 1;
            // A zero is followed by how many more there are, three at a time.
            let mut more = count == 0;
            while more {
                let zeros = bits(position)? as usize & 3;
                position += 2;
                symbol += zeros;
                more = zeros == 3;
            }
        }
        input.split(position.div_ceil(8))?;
        self.build(&counts, log)
    }

    /// The first state of a stream, as an index of this table.
    pub fn start(&self, bits: &mut Bits) -> Option<usize> {
        bits.take(self.log)
    }

    #[inline(always)]
    pub fn symbol(&self, state: usize) -> u8 {
        self.states[state & 511].symbol
    }

    #[inline(always)]
    pub fn next(&self, state: usize, bits: &mut Bits) -> Option<usize> {
        let state = self.states[state & 511];
        Some(usize::from(state.base) + bits.take(u32::from(state.bits))?)
    }
}

pub struct Huffman {
    /// The longest code, or 0 before the first table.
    log: u32,
    /// For every `log` bits, the symbol they start with, and above it the length of its code.
    codes: [u16; 1 << Self::MAX_LOG],
}

impl Huffman {
    const MAX_LOG: u32 = 11;

    pub const NEW: Self = Self {
        log: 0,
        codes: [0; 1 << Self::MAX_LOG],
    };

    /// Reads a tree description. `weights_table` is only scratch space.
    pub fn describe(&mut self, input: &mut Reader, weights_table: &mut Fse) -> Option<()> {
        let mut weights = [0_u8; 256];
        let mut count = 0;
        let mut push = |weight| {
            *weights[..255].get_mut(count)? = weight;
            count += 1;
            Some(())
        };
        let header = input.integer(1)? as usize;
        if header < 128 {
            let mut input = input.split(header)?;
            weights_table.describe(&mut input, 6, 13)?;
            let mut bits = input.bits()?;
            let mut state = weights_table.start(&mut bits)?;
            let mut other = weights_table.start(&mut bits)?;
            loop {
                push(weights_table.symbol(state))?;
                let next = weights_table.next(state, &mut bits);
                state = other;
                match next {
                    Some(next) => other = next,
                    None => break,
                }
            }
            push(weights_table.symbol(state))?;
        } else {
            let packed = input.split((header - 126) / 2)?.bytes()?;
            for index in 0..header - 127 {
                push(packed.get(index / 2)? >> (4 - index % 2 * 4) & 15)?;
            }
        }
        let total: u32 = weights.iter().map(|&weight| 1 << weight >> 1).sum();
        let log = total.checked_ilog2()? + 1;
        // The last weight is not stored: it fills the code space up to a power of two.
        let rest = (1 << log) - total;
        if log > Self::MAX_LOG || !rest.is_power_of_two() {
            return None;
        }
        weights[count] = rest.ilog2() as u8 + 1;
        self.log = log;
        let mut codes = &mut self.codes[..];
        for weight in 1..=log {
            for symbol in 0..=255 {
                if u32::from(weights[usize::from(symbol)]) == weight {
                    let (run, rest) = codes.split_at_mut_checked(1 << (weight - 1))?;
                    run.fill(symbol | ((log + 1 - weight) << 8) as u16);
                    codes = rest;
                }
            }
        }
        Some(())
    }

    /// Fills `output` from one stream, which must hold exactly that many symbols.
    pub fn decode(&self, input: Reader, output: &mut [u8]) -> Option<()> {
        if self.log == 0 {
            return None;
        }
        let mut bits = input.bits()?;
        // Five codes of at most eleven bits fit in one peek.
        for symbols in output.chunks_mut(5) {
            let mut window = bits.peek()?;
            let mut used = 0;
            for symbol in symbols {
                let code =
                    self.codes[(window >> (64 - self.log)) as usize & (self.codes.len() - 1)];
                *symbol = code as u8;
                window <<= code >> 8;
                used += usize::from(code >> 8);
            }
            bits.position = bits.position.checked_sub(used)?;
        }
        bits.is_empty().then_some(())
    }
}
