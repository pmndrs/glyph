//! Compiles steps, written in a small language, to the instructions `program::script` runs.
//!
//! A file holds `const NAME = number`, `const NAME = {members}`, `fn name(a, b) { … }` and
//! `step name { … }`. Functions are written out where they are called; a variable given to one is
//! the function's own while it runs, so it can be changed. Statements are assignments, `if`,
//! `while`, `loop`, `for x in a..b`, with `down` after it from the last place to the first,
//! `break`, `return`, and calls. `g[i].field` is a field of a record. All values are numbers, and
//! those in sets are below 64, one by one or as `a..b`.

use super::scripts::PARAMETER_NAMES;
use super::tag;
use crate::program::record as bits;
use crate::program::wire::*;
use std::collections::HashMap;

const SOURCES: [&str; 8] = [
    include_str!("steps/syllables.step"),
    include_str!("steps/arabic.step"),
    include_str!("steps/hebrew.step"),
    include_str!("steps/thai.step"),
    include_str!("steps/hangul.step"),
    include_str!("steps/indic.step"),
    include_str!("steps/khmer_myanmar.step"),
    include_str!("steps/universal.step"),
];

/// Numbers of the machine steps may name.
const MACHINE: &[(&str, i64)] = &[
    ("MARK", bits::CHARACTER_MARK as i64),
    ("NONSPACING", bits::NONSPACING as i64),
    ("CONTINUES", bits::CONTINUES as i64),
    ("IGNORABLE", bits::IGNORABLE as i64),
    ("JOINING", bits::JOINING as i64),
    ("NON_JOINER", bits::NON_JOINER as i64),
    ("SUBSTITUTED", bits::SUBSTITUTED as i64),
    ("LIGATED", bits::LIGATED as i64),
    ("MULTIPLIED", bits::MULTIPLIED as i64),
    ("WHOLE", WHOLE as i64),
    ("OR", OR as i64),
    ("LEAST", MIN as i64),
    ("WITHOUT", WITHOUT as i64),
    ("TURNS_AROUND", TURNS_AROUND as i64),
    ("SETS_MORE", SETS_MORE as i64),
    ("TURNED", TURNED as i64),
    ("KEEPS_CLUSTERS", KEEPS_CLUSTERS as i64),
    ("NO_DOTTED_CIRCLE", bits::NO_DOTTED_CIRCLE as i64),
];

type Tokens = Vec<String>;

#[derive(Clone, Debug)]
enum Expr {
    Number(i64),
    Name(String),
    Field(Box<Expr>, u32),
    Binary(u32, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
    /// The first or last place in a range whose field passes a test.
    Find(bool, Box<Expr>, Box<Expr>, u32, u32, Vec<Expr>),
}

#[derive(Clone, Debug)]
enum Cond {
    Compare(u32, Expr, Expr),
    /// Whether a value is in a set given as two halves.
    Among(bool, Expr, Expr, Expr),
    Both(Box<Cond>, Box<Cond>),
    Either(Box<Cond>, Box<Cond>),
}

#[derive(Clone, Debug)]
enum Statement {
    Assign(String, Expr),
    Put(Expr, u32, Expr),
    If(Cond, Vec<Statement>, Vec<Statement>),
    While(Option<Cond>, Vec<Statement>, Vec<Statement>),
    Break,
    Return,
    Call(String, Vec<Expr>),
}

struct Function {
    names: Vec<String>,
    body: Vec<Statement>,
}

/// What the sources define.
pub struct Library {
    constants: HashMap<String, i64>,
    functions: HashMap<String, Function>,
    steps: HashMap<String, Vec<Statement>>,
}

const FIELD_NAMES: [&str; FIELDS as usize] = [
    "syllable", "category", "position", "origin", "still", "type", "char", "mask", "props",
    "glyph", "part", "order", "width", "advance", "offset",
];

fn field(name: &str) -> u32 {
    let at = FIELD_NAMES.iter().position(|f| *f == name);
    at.unwrap_or_else(|| panic!("no field {name}")) as u32
}

fn tokens(source: &str) -> Tokens {
    let mut all: Tokens = Vec::new();
    for line in source.lines() {
        let line = line.split('#').next().unwrap();
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if c.is_whitespace() {
                continue;
            }
            let mut token = c.to_string();
            if c.is_alphanumeric() || c == '_' {
                while let Some(c) = chars.next_if(|c| c.is_alphanumeric() || *c == '_') {
                    token.push(c);
                }
            } else {
                for pair in [
                    "==", "!=", "<=", ">=", "&&", "||", "..", "<<", ">>", "|=", "+=", "-=",
                ] {
                    if pair.starts_with(c) && chars.peek() == pair.chars().nth(1).as_ref() {
                        token.push(chars.next().unwrap());
                        break;
                    }
                }
            }
            all.push(token);
        }
    }
    all
}

struct Parser<'a> {
    tokens: Tokens,
    at: usize,
    constants: &'a mut HashMap<String, i64>,
}

impl Parser<'_> {
    fn peek(&self) -> &str {
        self.tokens.get(self.at).map_or("", |t| t)
    }
    fn next(&mut self) -> String {
        self.at += 1;
        self.tokens[self.at - 1].clone()
    }
    fn is(&mut self, token: &str) -> bool {
        let is = self.peek() == token;
        self.at += is as usize;
        is
    }
    fn want(&mut self, token: &str) {
        let around = self.at.saturating_sub(8)..(self.at + 4).min(self.tokens.len());
        assert!(self.is(token), "no {token} in {:?}", &self.tokens[around]);
    }

    /// A set in braces, whose members are constants, or a value whose bits are the members.
    fn set(&mut self) -> (Expr, Expr) {
        if self.peek() != "{" {
            if let Some(bits) = self.constants.get(self.peek()).copied() {
                self.at += 1;
                return halves(bits);
            }
            return (self.term(), Expr::Number(0));
        }
        let bits = self.members();
        halves(bits)
    }
    fn members(&mut self) -> i64 {
        self.want("{");
        let mut bits = 0;
        while !self.is("}") {
            let first = self.number();
            let end = if self.is("..") {
                self.number()
            } else {
                first + 1
            };
            (first..end).for_each(|member| bits |= 1 << member);
            self.is(",");
        }
        bits
    }
    fn number(&mut self) -> i64 {
        let token = self.next();
        match token.strip_prefix("0x") {
            Some(hex) => i64::from_str_radix(hex, 16).unwrap(),
            None => token.parse().unwrap_or_else(|_| {
                let known = self.constants.get(&token);
                *known.unwrap_or_else(|| panic!("{token} is no constant"))
            }),
        }
    }

    fn arguments(&mut self) -> Vec<Expr> {
        let mut all = Vec::new();
        while !self.is(")") {
            all.push(self.expr());
            self.is(",");
        }
        all
    }

    fn term(&mut self) -> Expr {
        if self.is("(") {
            let inner = self.expr();
            self.want(")");
            return inner;
        }
        if self.is("-") {
            let value = self.number();
            return Expr::Number(-value);
        }
        if self.peek().starts_with(|c: char| c.is_ascii_digit())
            || self.constants.contains_key(self.peek())
        {
            return Expr::Number(self.number());
        }
        let name = self.next();
        if name == "g" && self.is("[") {
            let at = self.expr();
            self.want("]");
            self.want(".");
            let name = self.next();
            return Expr::Field(at.into(), field(&name));
        }
        if (name == "first" || name == "last") && self.is("(") {
            let from = self.expr();
            self.want(",");
            let to = self.expr();
            self.want(",");
            let field = field(&self.next());
            let negated = self.is("not");
            let how = self.next();
            let (test, operands) = match how.as_str() {
                "in" => {
                    let (low, high) = self.set();
                    (if negated { FIND_OUT } else { FIND_IN }, vec![low, high])
                }
                "==" => (FIND_EQUAL, vec![self.sum(), Expr::Number(0)]),
                "!=" => (FIND_OTHER, vec![self.sum(), Expr::Number(0)]),
                "&" => (FIND_BITS, vec![self.sum(), Expr::Number(0)]),
                how => panic!("{how} in a search"),
            };
            self.want(")");
            return Expr::Find(
                name == "last",
                from.into(),
                to.into(),
                field,
                test,
                operands,
            );
        }
        if self.is("(") {
            return Expr::Call(name, self.arguments());
        }
        Expr::Name(name)
    }

    fn product(&mut self) -> Expr {
        let mut left = self.term();
        loop {
            let op = match self.peek() {
                "*" => MULTIPLY,
                "/" => DIVIDE,
                _ => return left,
            };
            self.at += 1;
            left = Expr::Binary(op, left.into(), self.term().into());
        }
    }
    fn sum(&mut self) -> Expr {
        let mut left = self.product();
        loop {
            let op = match self.peek() {
                "+" => ADD,
                "-" => SUBTRACT,
                "&" => AND,
                "|" => OR,
                "<<" => SHIFT_LEFT,
                ">>" => SHIFT_RIGHT,
                _ => return left,
            };
            self.at += 1;
            left = Expr::Binary(op, left.into(), self.product().into());
        }
    }
    fn expr(&mut self) -> Expr {
        self.sum()
    }

    fn comparison(&mut self) -> Cond {
        if self.is("not") {
            let inner = self.comparison();
            return negate(inner);
        }
        // A bracket may hold a condition or a value; try the condition first.
        if self.peek() == "(" {
            let start = self.at;
            let mut depth = 0;
            let mut is_condition = false;
            for token in &self.tokens[start..] {
                match token.as_str() {
                    "(" => depth += 1,
                    ")" => depth -= 1,
                    "&&" | "||" | "==" | "!=" | "<" | ">" | "<=" | ">=" | "in" => {
                        is_condition |= depth == 1;
                    }
                    _ => {}
                }
                if depth == 0 {
                    break;
                }
            }
            if is_condition {
                self.at += 1;
                let inner = self.condition();
                self.want(")");
                return inner;
            }
        }
        let left = self.expr();
        let negated = self.is("not");
        if self.is("in") {
            let (low, high) = self.set();
            return Cond::Among(!negated, left, low, high);
        }
        let (op, swap) = match self.peek() {
            "==" => (IF_EQUAL, false),
            "!=" => (IF_OTHER, false),
            "<" => (IF_LESS, false),
            ">" => (IF_LESS, true),
            "<=" => (IF_AT_MOST, false),
            ">=" => (IF_AT_MOST, true),
            _ => return Cond::Compare(IF_OTHER, left, Expr::Number(0)),
        };
        self.at += 1;
        let right = self.expr();
        if swap {
            Cond::Compare(op, right, left)
        } else {
            Cond::Compare(op, left, right)
        }
    }
    fn condition(&mut self) -> Cond {
        let mut any = self.all();
        while self.is("||") {
            any = Cond::Either(any.into(), self.all().into());
        }
        any
    }
    fn all(&mut self) -> Cond {
        let mut all = self.comparison();
        while self.is("&&") {
            all = Cond::Both(all.into(), self.comparison().into());
        }
        all
    }

    fn block(&mut self) -> Vec<Statement> {
        self.want("{");
        let mut all = Vec::new();
        while !self.is("}") {
            self.statement(&mut all);
        }
        all
    }

    fn choice(&mut self) -> Statement {
        let cond = self.condition();
        let yes = self.block();
        let no = if self.is("else") {
            if self.is("if") {
                vec![self.choice()]
            } else {
                self.block()
            }
        } else {
            Vec::new()
        };
        Statement::If(cond, yes, no)
    }

    fn statement(&mut self, all: &mut Vec<Statement>) {
        if self.is("if") {
            return all.push(self.choice());
        }
        if self.is("while") {
            let cond = self.condition();
            return all.push(Statement::While(Some(cond), self.block(), Vec::new()));
        }
        if self.is("loop") {
            return all.push(Statement::While(None, self.block(), Vec::new()));
        }
        if self.is("for") {
            let name = self.next();
            self.want("in");
            let from = self.expr();
            self.want("..");
            let to = self.expr();
            let step = |op| {
                let one = Expr::Number(1).into();
                Expr::Binary(op, Expr::Name(name.clone()).into(), one)
            };
            // `down` runs from the last place to the first.
            if self.is("down") {
                all.push(Statement::Assign(name.clone(), to));
                let mut body = vec![Statement::Assign(name.clone(), step(SUBTRACT))];
                body.extend(self.block());
                let more = Cond::Compare(IF_LESS, from, Expr::Name(name));
                return all.push(Statement::While(Some(more), body, Vec::new()));
            }
            all.push(Statement::Assign(name.clone(), from));
            let body = self.block();
            let next = Statement::Assign(name.clone(), step(ADD));
            let more = Cond::Compare(IF_LESS, Expr::Name(name), to);
            return all.push(Statement::While(Some(more), body, vec![next]));
        }
        if self.is("break") {
            return all.push(Statement::Break);
        }
        if self.is("return") {
            return all.push(Statement::Return);
        }
        let to = self.term();
        if let Expr::Call(name, arguments) = to {
            return all.push(Statement::Call(name, arguments));
        }
        let how = self.next();
        let mut value = self.expr();
        let op = match how.as_str() {
            "=" => None,
            "+=" => Some(ADD),
            "-=" => Some(SUBTRACT),
            "|=" => Some(OR),
            how => panic!("{how} after {to:?}"),
        };
        if let Some(op) = op {
            value = Expr::Binary(op, to.clone().into(), value.into());
        }
        all.push(match to {
            Expr::Name(name) => Statement::Assign(name, value),
            Expr::Field(at, field) => Statement::Put(*at, field, value),
            to => panic!("cannot assign to {to:?}"),
        });
    }
}

fn halves(bits: i64) -> (Expr, Expr) {
    let half = |v: i64| Expr::Number(v as u32 as i32 as i64);
    (half(bits), half(bits >> 32))
}

fn negate(cond: Cond) -> Cond {
    match cond {
        Cond::Compare(op, a, b) => match op {
            IF_EQUAL => Cond::Compare(IF_OTHER, a, b),
            IF_OTHER => Cond::Compare(IF_EQUAL, a, b),
            IF_LESS => Cond::Compare(IF_AT_MOST, b, a),
            _ => Cond::Compare(IF_LESS, b, a),
        },
        Cond::Among(is, v, low, high) => Cond::Among(!is, v, low, high),
        Cond::Both(a, b) => Cond::Either(negate(*a).into(), negate(*b).into()),
        Cond::Either(a, b) => Cond::Both(negate(*a).into(), negate(*b).into()),
    }
}

impl Library {
    /// `numbers` are what steps call tables and the like.
    pub fn new(numbers: impl IntoIterator<Item = (String, i64)>) -> Self {
        let mut constants: HashMap<String, i64> = numbers.into_iter().collect();
        constants.extend(
            MACHINE
                .iter()
                .map(|(name, value)| (name.to_string(), *value)),
        );
        let (mut functions, mut steps) = (HashMap::new(), HashMap::new());
        for source in SOURCES {
            let mut p = Parser {
                tokens: tokens(source),
                at: 0,
                constants: &mut constants,
            };
            while p.at < p.tokens.len() {
                let what = p.next();
                let name = p.next();
                match what.as_str() {
                    "const" => {
                        p.want("=");
                        let value = if p.peek() == "{" {
                            p.members()
                        } else {
                            p.number()
                        };
                        assert!(p.constants.insert(name, value).is_none());
                    }
                    "fn" => {
                        p.want("(");
                        let mut names = Vec::new();
                        while !p.is(")") {
                            names.push(p.next());
                            p.is(",");
                        }
                        let body = p.block();
                        functions.insert(name, Function { names, body });
                    }
                    "step" => {
                        let body = p.block();
                        steps.insert(name, body);
                    }
                    what => panic!("{what} {name}"),
                }
            }
        }
        Self {
            constants,
            functions,
            steps,
        }
    }

    /// The words of a step.
    pub fn compile(&self, name: &str) -> Vec<u32> {
        let mut code = Code {
            library: self,
            words: Vec::new(),
            scopes: vec![HashMap::new()],
            used: FIRST_FREE,
            breaks: Vec::new(),
            returns: vec![Vec::new()],
        };
        let given = ["count", "flags", "version"].iter().chain(&PARAMETER_NAMES);
        for (at, name) in given.enumerate() {
            code.scopes[0].insert(name.to_string(), at as u32);
        }
        code.block(&self.steps[name]);
        let returns = code.returns.pop().unwrap();
        code.land(returns);
        code.words.push(END);
        code.words
    }
}

struct Code<'a> {
    library: &'a Library,
    words: Vec<u32>,
    /// Registers of variables, those of functions being written out on top.
    scopes: Vec<HashMap<String, u32>>,
    used: u32,
    /// Jumps out of loops and functions, to be pointed at their ends.
    breaks: Vec<Vec<usize>>,
    returns: Vec<Vec<usize>>,
}

/// The register a value is in, or the value.
pub fn immediate(value: i64) -> u32 {
    let value = value as i32;
    ((value << 1 ^ value >> 31) as u32) << 1 | 1
}

impl Code<'_> {
    fn land(&mut self, jumps: Vec<usize>) {
        for at in jumps {
            self.words[at] = self.words.len() as u32;
        }
    }
    fn jump(&mut self) -> usize {
        self.words.extend([JUMP, 0]);
        self.words.len() - 1
    }
    fn fresh(&mut self) -> u32 {
        self.used += 1;
        assert!(self.used <= REGISTERS as u32, "too many variables");
        self.used - 1
    }
    fn variable(&mut self, name: &str) -> u32 {
        if let Some(at) = self.scopes.last().unwrap().get(name) {
            return *at;
        }
        // What a script's plan says is seen everywhere.
        if let Some(at) = self.scopes[0].get(name).filter(|at| **at < FIRST_FREE) {
            return *at;
        }
        let at = self.fresh();
        self.scopes.last_mut().unwrap().insert(name.into(), at);
        at
    }

    /// Computes a value, which ends up in a register or is known now.
    fn operand(&mut self, expr: &Expr) -> u32 {
        match expr {
            Expr::Number(value) => {
                // One bit tells it from a register and one is its sign.
                if (-(1 << 29)..1 << 29).contains(value) {
                    return immediate(*value);
                }
                let to = self.fresh();
                self.words.extend([LOAD, to, *value as u32]);
                to << 1
            }
            Expr::Name(name) => {
                let known = self.scopes.last().unwrap().contains_key(name)
                    || self.scopes[0].get(name).is_some_and(|at| *at < FIRST_FREE);
                assert!(known, "{name} has no value");
                self.variable(name) << 1
            }
            expr => {
                let to = self.fresh();
                self.value(expr, to);
                to << 1
            }
        }
    }

    /// The words of a call, by the shapes of its instruction.
    fn operands(&mut self, shape: &[u8], name: &str, arguments: &[Expr]) -> Vec<u32> {
        let feature = |argument: &Expr| match argument {
            Expr::Name(name) => tag(name.as_bytes().try_into().unwrap()),
            other => panic!("{name} of {other:?}"),
        };
        if shape == b"s" {
            let count = arguments.len() as u32;
            return [count]
                .into_iter()
                .chain(arguments.iter().map(feature))
                .collect();
        }
        assert!(arguments.len() <= shape.len(), "{name}");
        let words = shape
            .iter()
            .enumerate()
            .map(|(i, kind)| match (kind, arguments.get(i)) {
                (b'n', Some(argument)) => feature(argument),
                (b'v', Some(argument)) => self.operand(argument),
                (b'v', None) if name == "would" => immediate(-1),
                (b'f', Some(Expr::Name(name))) => field(name),
                (b'a' | b'c' | b'l' | b'o', Some(Expr::Number(number))) => *number as u32,
                (_, argument) => panic!("{name} of {argument:?}"),
            });
        words.collect()
    }

    fn value(&mut self, expr: &Expr, to: u32) {
        let used = self.used;
        match expr {
            Expr::Number(_) | Expr::Name(_) => {
                let from = self.operand(expr);
                self.words.extend([MOVE, to, from]);
            }
            Expr::Field(at, field) => {
                let at = self.operand(at);
                self.words.extend([GET, to, *field, at]);
            }
            Expr::Binary(op, a, b) => {
                let (a, b) = (self.operand(a), self.operand(b));
                self.words.extend([*op, to, a, b]);
            }
            Expr::Find(is_last, from, end, field, test, operands) => {
                let (from, end) = (self.operand(from), self.operand(end));
                let operands: Vec<_> = operands.iter().map(|o| self.operand(o)).collect();
                let op = if *is_last { LAST } else { FIRST };
                self.words.extend([op, to, from, end, *field, *test]);
                self.words.extend(operands);
            }
            Expr::Call(name, arguments) => {
                let op = match name.as_str() {
                    "min" => MIN,
                    "max" => MAX,
                    "without" => WITHOUT,
                    "mask" => MASK,
                    "would" => WOULD,
                    "lookup" => LOOKUP,
                    "glyph" => GLYPH_OF,
                    "advance" => ADVANCE_OF,
                    "around" => AROUND,
                    "properties" => PROPERTIES,
                    "paired" => PAIRED,
                    name => panic!("no function {name}"),
                };
                let mut words = vec![op, to];
                words.extend(self.operands(&SHAPES[op as usize][1..], name, arguments));
                self.words.extend(words);
            }
        }
        self.used = used.max(to + 1);
    }

    /// Jumps when a condition is not met; the jumps are returned to be pointed somewhere.
    fn unless(&mut self, cond: &Cond) -> Vec<usize> {
        let used = self.used;
        let jumps = match cond {
            Cond::Compare(..) | Cond::Among(..) => {
                match negate(cond.clone()) {
                    Cond::Compare(op, a, b) => {
                        let (a, b) = (self.operand(&a), self.operand(&b));
                        self.words.extend([op, a, b, 0]);
                    }
                    Cond::Among(is, value, low, high) => {
                        let value = self.operand(&value);
                        let (low, high) = (self.operand(&low), self.operand(&high));
                        let op = if is { IF_IN } else { IF_OUT };
                        self.words.extend([op, value, low, high, 0]);
                    }
                    _ => unreachable!(),
                }
                vec![self.words.len() - 1]
            }
            Cond::Both(a, b) => {
                let mut jumps = self.unless(a);
                jumps.extend(self.unless(b));
                jumps
            }
            Cond::Either(a, b) => {
                // When the first is met, past the second.
                let met = self.unless(&negate((**a).clone()));
                let jumps = self.unless(b);
                self.land(met);
                jumps
            }
        };
        self.used = used;
        jumps
    }

    fn block(&mut self, statements: &[Statement]) {
        for statement in statements {
            self.statement(statement);
        }
    }

    fn statement(&mut self, statement: &Statement) {
        match statement {
            Statement::Assign(name, value) => {
                let to = self.variable(name);
                self.value(value, to);
            }
            Statement::Put(at, field, value) => {
                let used = self.used;
                let (at, value) = (self.operand(at), self.operand(value));
                self.words.extend([PUT, *field, at, value]);
                self.used = used;
            }
            Statement::If(cond, yes, no) => {
                let jumps = self.unless(cond);
                self.block(yes);
                if no.is_empty() {
                    return self.land(jumps);
                }
                let past = self.jump();
                self.land(jumps);
                self.block(no);
                self.land(vec![past]);
            }
            Statement::While(cond, body, next) => {
                let start = self.words.len();
                let jumps = cond.as_ref().map_or(Vec::new(), |cond| self.unless(cond));
                self.breaks.push(jumps);
                self.block(body);
                self.block(next);
                self.words.extend([JUMP, start as u32]);
                let ends = self.breaks.pop().unwrap();
                self.land(ends);
            }
            Statement::Break => {
                let jump = self.jump();
                self.breaks.last_mut().unwrap().push(jump);
            }
            Statement::Return => {
                let jump = self.jump();
                self.returns.last_mut().unwrap().push(jump);
            }
            Statement::Call(name, arguments) => self.call(name, arguments),
        }
    }

    fn call(&mut self, name: &str, arguments: &[Expr]) {
        let used = self.used;
        if let Some(function) = self.library.functions.get(name) {
            assert_eq!(function.names.len(), arguments.len(), "{name}");
            let mut scope = HashMap::new();
            for (name, argument) in function.names.iter().zip(arguments) {
                // A variable is given as itself, so that a function can change it.
                let at = match argument {
                    Expr::Name(name) => self.variable(name),
                    argument => {
                        let at = self.fresh();
                        self.value(argument, at);
                        at
                    }
                };
                scope.insert(name.clone(), at);
            }
            self.scopes.push(scope);
            self.returns.push(Vec::new());
            self.block(&function.body);
            let returns = self.returns.pop().unwrap();
            self.land(returns);
            self.scopes.pop();
            // Variables its caller made while it was given them stay.
            let kept = self.scopes.iter().flat_map(|s| s.values()).max();
            self.used = used.max(kept.map_or(0, |at| at + 1));
            return;
        }
        let op = match name {
            "merge" => MERGE,
            "merge_grapheme" => MERGE_GRAPHEME,
            "unsafe_to_break" => UNSAFE_TO_BREAK,
            "unsafe_to_concat" => UNSAFE_TO_CONCAT,
            "rotate" => ROTATE,
            "reverse" => TURN,
            "insert" => INSERT,
            "remove" => REMOVE,
            "scan" => SCAN,
            "classify" => CLASSIFY,
            "select" => SELECT,
            "forget" => FORGET,
            "each" => EACH,
            "repeat" => REPEAT,
            name => panic!("no function {name}"),
        };
        let operands = self.operands(SHAPES[op as usize], name, arguments);
        self.words.push(op);
        self.words.extend(operands);
        self.used = used;
    }
}
