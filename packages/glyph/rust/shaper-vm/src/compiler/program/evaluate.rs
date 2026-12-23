//! Steps evaluated as far as a font lets them be. What the machine tells a step of a script is known
//! when all the font's scripts agree on it, and so is that a feature the font lacks does nothing.
//! Branches never taken and values never asked for are left out.

use super::Out;
use crate::program::script::compute;
use crate::program::wire::*;
use std::collections::BTreeSet;

/// Bits of a register that are the same whenever a place is come to, and what they are.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Bits {
    known: u32,
    value: u32,
}

impl Bits {
    pub const NONE: Self = Self { known: 0, value: 0 };

    pub fn all(value: u32) -> Self {
        Self { known: !0, value }
    }
    fn whole(self) -> Option<i32> {
        (self.known == !0).then_some(self.value as i32)
    }
    pub fn join(self, other: Self) -> Self {
        let known = self.known & other.known & !(self.value ^ other.value);
        Self {
            known,
            value: self.value & known,
        }
    }
    fn of(ones: u32, zeros: u32) -> Self {
        Self {
            known: ones | zeros,
            value: ones,
        }
    }
    fn ones(self) -> u32 {
        self.known & self.value
    }
    fn zeros(self) -> u32 {
        self.known & !self.value
    }
}

fn calculated(op: u32, a: Bits, b: Bits) -> Bits {
    if let (Some(a), Some(b)) = (a.whole(), b.whole()) {
        return Bits::all(compute(op, a, b) as u32);
    }
    match op {
        AND => Bits::of(a.ones() & b.ones(), a.zeros() | b.zeros()),
        OR => Bits::of(a.ones() | b.ones(), a.zeros() & b.zeros()),
        WITHOUT => Bits::of(a.ones() & b.zeros(), a.zeros() | b.ones()),
        _ => Bits::NONE,
    }
}

type State = [Bits; REGISTERS];

/// An instruction with its words. Places to go are counted in instructions.
#[derive(Clone)]
struct Instruction {
    op: u32,
    words: Vec<u32>,
}

impl Instruction {
    fn shape(&self) -> &'static [u8] {
        SHAPES[self.op as usize]
    }
    /// The word that says where it goes, if it can go somewhere.
    fn target(&self) -> Option<usize> {
        self.shape().iter().position(|kind| *kind == b'g')
    }
    fn sets(&self) -> Option<u32> {
        (self.shape().first() == Some(&b'r')).then(|| self.words[0])
    }
    /// Registers it reads.
    fn reads(&self) -> impl Iterator<Item = u32> + '_ {
        let words = self.shape().iter().zip(&self.words);
        words
            .filter(|(kind, word)| **kind == b'v' && **word & 1 == 0)
            .map(|(_, word)| word >> 1)
    }
}

/// `given` is what is known of the registers the machine fills, and `has` whether the font has a
/// feature.
pub fn evaluate(code: &[u32], given: &[Bits], has: &dyn Fn(u32) -> bool) -> Vec<u32> {
    let mut all = read(code);
    loop {
        let before = all.len();
        let words = |all: &[Instruction]| all.iter().map(|i| i.words.len()).sum::<usize>();
        let size = words(&all);
        fold(&mut all, given, has);
        prune(&mut all);
        straighten(&mut all);
        if all.len() == before && words(&all) == size {
            return write(&all);
        }
    }
}

/// Writes a step as `Program::link` reads it.
pub fn pack(code: &[u32], out: &mut Out) {
    let mut recent: Vec<u32> = (0..REGISTERS as u32).collect();
    let mut since = |register: u32| {
        let at = recent.iter().position(|r| *r == register).unwrap();
        recent[..=at].rotate_right(1);
        at as u32
    };
    let all = read(code);
    out.num(all.len() as u32);
    for (at, instruction) in all.iter().enumerate() {
        out.num(instruction.op);
        for (i, word) in instruction.words.iter().enumerate() {
            match instruction.shape().get(i) {
                Some(b'r') => out.num(since(*word)),
                Some(b'v') if word & 1 == 0 => out.num(since(word >> 1) << 1),
                Some(b'g') => out.signed(*word as i32 - at as i32 - 1),
                _ => out.num(*word),
            }
        }
    }
}

/// Has jumps go straight to where they end up, and conditions around a jump go there themselves.
fn straighten(all: &mut Vec<Instruction>) {
    let mut targets = vec![0; all.len() + 1];
    for at in 0..all.len() {
        let Some(word) = all[at].target() else {
            continue;
        };
        let mut to = all[at].words[word];
        for _ in 0..all.len() {
            match &all[to as usize] {
                Instruction { op: JUMP, words } => to = words[0],
                _ => break,
            }
        }
        all[at].words[word] = to;
        if all[at].op == JUMP && all[to as usize].op == END {
            all[at] = all[to as usize].clone();
        }
    }
    for instruction in all.iter() {
        if let Some(word) = instruction.target() {
            targets[instruction.words[word] as usize] += 1;
        }
    }
    let ends = |at: usize| all.get(at).is_some_and(|i| i.op == END);
    let mut dropped: Vec<bool> = (0..all.len()).map(|at| ends(at) && ends(at + 1)).collect();
    for at in 0..all.len().saturating_sub(2) {
        let [condition, jump] = [&all[at], &all[at + 1]];
        let [a, b] = match condition.op {
            IF_EQUAL..=IF_OUT => [condition.words[0], condition.words[1]],
            _ => continue,
        };
        let word = condition.target().unwrap();
        let is_around = condition.words[word] as usize == at + 2 && jump.op == JUMP;
        if !is_around || targets[at + 1] != 0 {
            continue;
        }
        let to = jump.words[0];
        let condition = &mut all[at];
        condition.words[word] = to;
        condition.op = match condition.op {
            IF_EQUAL => IF_OTHER,
            IF_OTHER => IF_EQUAL,
            IF_IN => IF_OUT,
            IF_OUT => IF_IN,
            less => {
                condition.words[0] = b;
                condition.words[1] = a;
                IF_LESS + IF_AT_MOST - less
            }
        };
        dropped[at + 1] = true;
    }
    let mut dropped = dropped.into_iter();
    keep(all, |_| !dropped.next().unwrap());
}

fn read(code: &[u32]) -> Vec<Instruction> {
    let (mut all, mut places) = (Vec::new(), vec![0; code.len()]);
    let mut at = 0;
    while at < code.len() {
        places[at] = all.len();
        let shape = SHAPES[code[at] as usize];
        let mut length = shape.len();
        if shape == b"s" {
            length += code[at + 1] as usize;
        }
        all.push(Instruction {
            op: code[at],
            words: code[at + 1..][..length].to_vec(),
        });
        at += 1 + length;
    }
    for instruction in &mut all {
        if let Some(word) = instruction.target() {
            instruction.words[word] = places[instruction.words[word] as usize] as u32;
        }
    }
    all
}

fn write(all: &[Instruction]) -> Vec<u32> {
    let mut places = Vec::new();
    let mut end = 0;
    for instruction in all {
        places.push(end);
        end += 1 + instruction.words.len() as u32;
    }
    let mut code = Vec::new();
    for instruction in all {
        code.push(instruction.op);
        let target = instruction.target();
        code.extend(instruction.words.iter().enumerate().map(|(i, word)| {
            if Some(i) == target {
                places[*word as usize]
            } else {
                *word
            }
        }));
    }
    code
}

/// What a word that names a value stands for.
fn value(word: u32, state: &State) -> Bits {
    if word & 1 == 0 {
        return state[(word >> 1) as usize];
    }
    let zigzag = word >> 1;
    Bits::all(zigzag >> 1 ^ (zigzag & 1).wrapping_neg())
}

/// Whether a condition is met, if that is known.
fn is_met(instruction: &Instruction, state: &State) -> Option<bool> {
    if !(IF_EQUAL..=IF_OUT).contains(&instruction.op) {
        return None;
    }
    let of = |i: usize| value(instruction.words[i], state);
    let [a, b] = [of(0), of(1)];
    let both = || a.whole().zip(b.whole());
    let differ = (a.value ^ b.value) & a.known & b.known != 0;
    let equal = both().map(|(a, b)| a == b).or(differ.then_some(false));
    let among = || {
        let (value, low, high) = (a.whole()?, b.whole()?, of(2).whole()?);
        Some(crate::program::script::among(value, low, high))
    };
    match instruction.op {
        IF_EQUAL => equal,
        IF_OTHER => equal.map(|is| !is),
        IF_LESS => both().map(|(a, b)| a < b),
        IF_AT_MOST => both().map(|(a, b)| a <= b),
        IF_IN => among(),
        IF_OUT => among().map(|is| !is),
        _ => None,
    }
}

fn fold(all: &mut Vec<Instruction>, given: &[Bits], has: &dyn Fn(u32) -> bool) {
    let mut start = [Bits::all(0); REGISTERS];
    start[..given.len()].copy_from_slice(given);
    let mut states: Vec<Option<State>> = vec![None; all.len()];
    states[0] = Some(start);
    let mut waiting = vec![0];
    while let Some(at) = waiting.pop() {
        let instruction = &all[at];
        let mut state = states[at].unwrap();
        let target = instruction.target().map(|i| instruction.words[i] as usize);
        let met = is_met(instruction, &state);
        if let Some(to) = instruction.sets() {
            let word = &instruction.words;
            let lacks = || !has(word[1]);
            state[to as usize] = match instruction.op {
                LOAD => Bits::all(word[1]),
                MOVE => value(word[1], &state),
                op @ ADD..=WITHOUT => {
                    calculated(op, value(word[1], &state), value(word[2], &state))
                }
                MASK | WOULD if lacks() => Bits::all(0),
                _ => Bits::NONE,
            };
        }
        // Records may have come or gone.
        if matches!(instruction.op, INSERT | REMOVE | REPEAT) {
            state[0] = Bits::NONE;
        }
        let goes = target.filter(|_| met != Some(false));
        let ends = matches!(instruction.op, END | JUMP) || met == Some(true);
        for next in goes.into_iter().chain((!ends).then_some(at + 1)) {
            let joined = match states[next] {
                None => state,
                Some(old) => std::array::from_fn(|i| old[i].join(state[i])),
            };
            if states[next] != Some(joined) {
                states[next] = Some(joined);
                waiting.push(next);
            }
        }
    }
    for (at, instruction) in all.iter_mut().enumerate() {
        let Some(state) = &states[at] else {
            continue;
        };
        if let Some(met) = is_met(instruction, state) {
            let target = instruction.words[instruction.target().unwrap()];
            let to = if met { target } else { at as u32 + 1 };
            *instruction = Instruction {
                op: JUMP,
                words: vec![to],
            };
            continue;
        }
        for (kind, word) in instruction.shape().iter().zip(&mut instruction.words) {
            if *kind != b'v' {
                continue;
            }
            let known = value(*word, state).whole();
            if let Some(known) = known.filter(|v| (-(1 << 29)..1 << 29).contains(v)) {
                *word = super::steps::immediate(known as i64);
            }
        }
        if let (Some(to), true) = (
            instruction.sets(),
            (ADD..=WITHOUT).contains(&instruction.op),
        ) {
            let [a, b] = [1, 2].map(|i| value(instruction.words[i], state));
            if let Some(known) = calculated(instruction.op, a, b).whole() {
                *instruction = Instruction {
                    op: LOAD,
                    words: vec![to, known as u32],
                };
            }
        }
    }
    let mut kept = states.iter().map(Option::is_some);
    keep(all, |_| kept.next().unwrap());
}

/// Leaves out instructions. What went to one goes to the next that is kept.
fn keep(all: &mut Vec<Instruction>, mut is_kept: impl FnMut(&Instruction) -> bool) {
    let kept: Vec<bool> = all.iter().map(|i| is_kept(i)).collect();
    let mut places = Vec::new();
    let mut count = 0;
    for kept in &kept {
        places.push(count);
        count += *kept as u32;
    }
    let mut kept = kept.iter();
    all.retain(|_| *kept.next().unwrap());
    for instruction in all {
        if let Some(word) = instruction.target() {
            instruction.words[word] = places[instruction.words[word] as usize];
        }
    }
}

/// Leaves out values nobody asks for and jumps to the next instruction.
fn prune(all: &mut Vec<Instruction>) {
    let mut wanted: Vec<BTreeSet<u32>> = vec![BTreeSet::new(); all.len()];
    let after = |all: &[Instruction], wanted: &[BTreeSet<u32>], at: usize| {
        let instruction = &all[at];
        let goes = instruction.target().map(|i| instruction.words[i] as usize);
        let next = (!matches!(instruction.op, END | JUMP)).then_some(at + 1);
        let next = goes.into_iter().chain(next);
        next.flat_map(|to| wanted[to].iter().copied())
            .collect::<BTreeSet<u32>>()
    };
    loop {
        let mut changed = false;
        for at in (0..all.len()).rev() {
            let mut set = after(all, &wanted, at);
            if let Some(to) = all[at].sets() {
                set.remove(&to);
            }
            set.extend(all[at].reads());
            changed |= set != wanted[at];
            wanted[at] = set;
        }
        if !changed {
            break;
        }
    }
    let is_kept: Vec<bool> = (0..all.len())
        .map(|at| match all[at].sets() {
            Some(to) => after(all, &wanted, at).contains(&to),
            None => all[at].op != JUMP || all[at].words[0] as usize != at + 1,
        })
        .collect();
    let mut is_kept = is_kept.into_iter();
    keep(all, |_| is_kept.next().unwrap());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branches_that_are_known_go() {
        let word = |v: i64| super::super::steps::immediate(v);
        // if r1 & 4 { count's record 0 is put } else { r9 = 1 }
        let code = [
            AND,
            8,
            1 << 1,
            word(4), //
            IF_EQUAL,
            8 << 1,
            word(0),
            14, //
            PUT,
            1,
            word(0),
            word(7), //
            JUMP,
            17, //
            LOAD,
            9,
            1, //
            END,
        ];
        let given = [Bits::NONE, Bits { known: 4, value: 4 }];
        let left = evaluate(&code, &given, &|_| true);
        assert_eq!(left, [PUT, 1, word(0), word(7), END]);
        let given = [Bits::NONE, Bits { known: 4, value: 0 }];
        assert_eq!(evaluate(&code, &given, &|_| true), [END]);
        let given = [Bits::NONE, Bits::NONE];
        let left = evaluate(&code, &given, &|_| true);
        assert_eq!(left.len(), 4 + 4 + 4 + 1);
    }
}
