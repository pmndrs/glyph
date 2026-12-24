// Writes the rules by which the compiler finds the OpenType language systems of a BCP 47 language, from
// the table of a HarfBuzz source folder: first its rules for languages of several parts, in order, then
// languages of one part by name, without tags where HarfBuzz has none for them.
// `rust/shaper-vm/tests/language.rs` fails when the file and the library differ.
import { readFileSync, writeFileSync } from 'node:fs';
const [harfbuzz] = process.argv.slice(2);
if (harfbuzz === undefined) throw new Error('usage: generate-language-tag-data.mjs <source of HarfBuzz>');
const output = new URL('../rust/shaper-vm/src/compiler/languages.txt', import.meta.url);
const source = readFileSync(`${harfbuzz}/src/hb-ot-tag-table.hh`, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
const spelled = /HB_TAG\('(.)','(.)','(.)','(.)'\)|HB_TAG_NONE/gu;
const tagsIn = (text) => [...text.matchAll(spelled)].map((m) => m.slice(1).join('').trim());
const table = (name) => source.slice(source.indexOf(` ${name}[] = {`)).split('\n};')[0];
const words = new Map();
const add = (word, ...tags) => words.set(word, [...(words.get(word) ?? []), ...tags]);
for (const word of tagsIn(table('ot_languages3_blocked'))) add(word);
for (const name of ['ot_languages2', 'ot_languages3']) {
  const all = tagsIn(table(name));
  for (let i = 0; i < all.length; i += 2) add(all[i], ...all.slice(i + 1, i + 2).filter(Boolean));
}
const values = tagsIn(table('ot_languages3_multi_values'));
const ranges = table('ot_languages3_multi').matchAll(/(HB_TAG\([^)]*\)),\s*(\d+),\s*(\d+)/gu);
for (const [, word, at, count] of ranges) add(tagsIn(word)[0], ...values.slice(+at, +at + +count));
const rules = [];
let first = '';
const body = source.slice(source.indexOf('hb_ot_tags_from_complex_language')).split('\n}\n')[0];
for (const part of body.split(/(?=\n\s*(?:if \((?:subtag|lang_matches|0 ==)|case '))/u)) {
  first = /case '(.)'/u.exec(part)?.[1] ?? first;
  const texts = [...(/if \((.*(?:\n.*)?)\)\n/u.exec(part)?.[1] ?? '').matchAll(/"([^"]*)"/gu)].map((m) => m[1]);
  if (texts.length === 0) continue;
  const pattern = first === '' ? ['', texts[0]] : [first + texts[0], texts[1] ?? ''];
  rules.push([pattern.join('*').replace(/\*$/u, ''), ...tagsIn(part)]);
}
const lines = [...rules, ...[...words].sort(([a], [b]) => (a < b ? -1 : 1)).map(([word, tags]) => [word, ...tags])];
writeFileSync(output, lines.map((line) => line.join(' ') + '\n').join(''));
