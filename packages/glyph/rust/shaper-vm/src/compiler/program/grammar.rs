//! Compiles syllable grammars to tables: regular expressions over character categories, longest
//! match wins, the first alternative on a tie.

use std::collections::{BTreeMap, BTreeSet, HashMap};

/// `names` are the categories. `rules` are lines of `name = expression`; a line `=> n expression`
/// is an alternative that yields syllable type `n`.
pub struct Table {
    /// The column of each category.
    pub classes: Vec<u8>,
    pub columns: usize,
    /// `next[state * columns + column]`; state 0 is a dead end, state 1 the start.
    pub next: Vec<u8>,
    /// The type of a syllable that ends in each state, 255 for none.
    pub accept: Vec<u8>,
}

#[derive(Clone, Debug)]
enum Node {
    Set(Vec<u8>),
    All(Vec<Node>),
    Any(Vec<Node>),
    /// At least `0` or `1` times, more than once if the second field says so.
    Times(Box<Node>, bool, bool),
}

struct Parser<'a> {
    tokens: Vec<&'a str>,
    at: usize,
    known: &'a HashMap<String, Node>,
}

impl Parser<'_> {
    fn peek(&self) -> &str {
        self.tokens.get(self.at).copied().unwrap_or("")
    }

    fn any(&mut self) -> Node {
        let mut all = vec![self.all()];
        while self.peek() == "|" {
            self.at += 1;
            all.push(self.all());
        }
        Node::Any(all)
    }

    fn all(&mut self) -> Node {
        let mut all = Vec::new();
        while !matches!(self.peek(), "" | "|" | ")") {
            let mut node = if self.peek() == "(" {
                self.at += 1;
                let inner = self.any();
                assert_eq!(self.peek(), ")");
                inner
            } else {
                self.known
                    .get(self.peek())
                    .unwrap_or_else(|| panic!("{}", self.peek()))
                    .clone()
            };
            self.at += 1;
            loop {
                node = match self.peek() {
                    "*" => Node::Times(node.into(), false, true),
                    "+" => Node::Times(node.into(), true, true),
                    "?" => Node::Times(node.into(), false, false),
                    _ => break,
                };
                self.at += 1;
            }
            all.push(node);
        }
        Node::All(all)
    }
}

#[derive(Default)]
struct Machine {
    empty: Vec<Vec<usize>>,
    on: Vec<Option<(Vec<u8>, usize)>>,
}

impl Machine {
    fn state(&mut self) -> usize {
        self.empty.push(Vec::new());
        self.on.push(None);
        self.empty.len() - 1
    }

    /// Adds `node` after state `from` and returns the state it ends in.
    fn add(&mut self, node: &Node, from: usize) -> usize {
        match node {
            Node::Set(set) => {
                let (start, end) = (self.state(), self.state());
                self.empty[from].push(start);
                self.on[start] = Some((set.clone(), end));
                end
            }
            Node::All(nodes) => nodes.iter().fold(from, |at, n| self.add(n, at)),
            Node::Any(nodes) => {
                let end = self.state();
                for n in nodes {
                    let last = self.add(n, from);
                    self.empty[last].push(end);
                }
                end
            }
            Node::Times(node, once, more) => {
                let (start, end) = (self.state(), self.state());
                self.empty[from].push(start);
                let last = self.add(node, start);
                self.empty[last].push(end);
                if *more {
                    self.empty[last].push(start);
                }
                if !once {
                    self.empty[from].push(end);
                }
                end
            }
        }
    }

    fn close(&self, states: impl IntoIterator<Item = usize>) -> BTreeSet<usize> {
        let mut todo: Vec<usize> = states.into_iter().collect();
        let mut all = BTreeSet::new();
        while let Some(s) = todo.pop() {
            if all.insert(s) {
                todo.extend(&self.empty[s]);
            }
        }
        all
    }
}

/// Text only has the categories `present`; what others do is left open.
pub fn compile(names: &[(&str, u8)], rules: &str, present: &dyn Fn(u8) -> bool) -> Table {
    let categories = 1 + names.iter().map(|n| n.1).max().unwrap();
    let mut known: HashMap<String, Node> = names
        .iter()
        .map(|(n, v)| {
            (
                n.to_string(),
                Node::Set([*v].into_iter().filter(|v| present(*v)).collect()),
            )
        })
        .collect();
    known.insert(
        "any".into(),
        Node::Set((0..categories).filter(|v| present(*v)).collect()),
    );
    let mut machine = Machine::default();
    let start = machine.state();
    let mut ends = Vec::new();
    for line in rules.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let (name, body) = line.split_once('=').unwrap();
        let spaced = ["(", ")", "|", "*", "+", "?"]
            .iter()
            .fold(body.trim_start_matches('>').to_string(), |s, t| {
                s.replace(t, &format!(" {t} "))
            });
        let mut tokens: Vec<&str> = spaced.split_whitespace().collect();
        let kind = body
            .starts_with('>')
            .then(|| tokens.remove(0).parse::<u8>().unwrap());
        let mut parser = Parser {
            tokens,
            at: 0,
            known: &known,
        };
        let node = parser.any();
        assert_eq!(parser.peek(), "", "{line}");
        match kind {
            Some(kind) => ends.push((machine.add(&node, start), kind)),
            None => drop(known.insert(name.trim().into(), node)),
        }
    }

    // Sets of machine states become states; 0 is the empty set.
    let mut sets = vec![BTreeSet::new(), machine.close([start])];
    let mut next: Vec<Vec<usize>> = Vec::new();
    while next.len() < sets.len() {
        let set = sets[next.len()].clone();
        let row = (0..categories).map(|c| {
            let to = set.iter().filter_map(|s| machine.on[*s].as_ref());
            let to = machine.close(to.filter(|(on, _)| on.contains(&c)).map(|(_, to)| *to));
            sets.iter().position(|s| *s == to).unwrap_or_else(|| {
                sets.push(to);
                sets.len() - 1
            })
        });
        let row = row.collect();
        next.push(row);
    }
    let accept: Vec<u8> = sets
        .iter()
        .map(|set| {
            ends.iter()
                .find(|(end, _)| set.contains(end))
                .map_or(255, |e| e.1)
        })
        .collect();

    // States that no text tells apart become one.
    let mut group: Vec<usize> = accept.iter().map(|a| usize::from(*a)).collect();
    loop {
        let mut ids = BTreeMap::new();
        let refined: Vec<usize> = (0..sets.len())
            .map(|s| {
                let key = (
                    group[s],
                    next[s].iter().map(|n| group[*n]).collect::<Vec<_>>(),
                );
                let id = ids.len();
                *ids.entry(key).or_insert(id)
            })
            .collect();
        if refined == group {
            break;
        }
        group = refined;
    }
    let count = 1 + group.iter().max().unwrap();
    assert!(group[0] == 0 && group[1] == 1 && count < 256);
    let one = |g: usize| group.iter().position(|x| *x == g).unwrap();
    let rows: Vec<Vec<usize>> = (0..count)
        .map(|g| next[one(g)].iter().map(|n| group[*n]).collect())
        .collect();
    let mut columns: Vec<Vec<usize>> = Vec::new();
    let classes = (0..usize::from(categories))
        .map(|c| {
            if !present(c as u8) {
                return 0;
            }
            let column: Vec<usize> = rows.iter().map(|r| r[c]).collect();
            columns
                .iter()
                .position(|k| *k == column)
                .unwrap_or_else(|| {
                    columns.push(column);
                    columns.len() - 1
                }) as u8
        })
        .collect();
    Table {
        classes,
        columns: columns.len(),
        next: (0..count)
            .flat_map(|r| columns.iter().map(move |c| c[r] as u8))
            .collect(),
        accept: (0..count).map(|g| accept[one(g)]).collect(),
    }
}
