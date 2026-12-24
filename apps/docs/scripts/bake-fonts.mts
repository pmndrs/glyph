import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// node scripts/bake-fonts.mts [--check] [name]...
// The .ttf files, two of which the browser itself sets the contents and the meter in, need HarfBuzz's hb-subset.
// Every font of the site, baked ahead of time into assets/ and cut to the characters it is there for. `FONTS` names the
// folder with the sources that are not among the benchmark fixtures.
const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(app, '../..');
const fixtures = join(root, 'benches/fixtures/fonts');
const sources = process.env.FONTS ?? join(root, '../fonts');

/** English, French, Italian, German and Spanish with their punctuation: room to retype any line of the site. */
const EFIGS =
  'U+0020-007E,U+00A1,U+00A3,U+00A9,U+00AB,U+00AE,U+00B0-00B1,U+00B7,U+00BB,U+00BF-00C4,U+00C6-00CF,U+00D1-00D4,U+00D6-00D7,U+00D9-00DC,U+00DF-00E4,U+00E6-00EF,U+00F1-00F4,U+00F6-00F7,U+00F9-00FC,U+0152-0153,U+0178,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+20AC,U+2122,U+2190-2193,U+2212';
const only = (text: string): string =>
  [...new Set(text)].map((one) => `U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`).join();
const KOREAN =
  '글자는모양이고문장은길입니다한국어줄은낱말에서끊어집니다서울에서부산까지가나다라마바사아자차카타파하우리나라말소리와달라안녕하세요도시지도봄여름가을겨울사람책읽기쓰새로운빛물불땅별밤낮오늘내일좋을를의이그저것수있없보여주들만큼더많작크문화세계평활판인쇄ㅎㅏㄴㄱㅡㄹ\u1112\u1161\u11ab\u1100\u1173\u11af';
const CHINESE =
  '天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈文字城市排印活版中国北京上海你好世界人山川火木土石田风花雪春夏大小多少长短高低前后左右东西南北一二三四五六七八九十百千万的是不了在有我他这个们说到时要就会可也对能子得着下过发作里用道行所然家种事方经么去法学如都同现当没动面起看定分还进好本点心新年名从此处无声每行自有尺度';

interface Font {
  readonly from: string;
  readonly keep: string;
  readonly as?: readonly string[];
}
/** The page draws letters of these as shapes, so they carry their outlines too. */
const OUTLINED = ['inter', 'black', 'serif', 'mono', 'arabic'];
const slug = ['--slug'];
const FONTS: Readonly<Record<string, Font>> = {
  inter: { from: join(fixtures, 'inter-v4.1/Inter-Regular.ttf'), keep: EFIGS },
  black: { from: join(sources, 'Geist-Black.ttf'), keep: EFIGS },
  serif: { from: join(fixtures, 'source-serif-4.005/SourceSerif4-Regular.ttf'), keep: EFIGS },
  // Its coding ligatures are contextual alternates, which a bake keeps.
  mono: { from: join(sources, 'JetBrainsMono-SemiBold.ttf'), keep: `${EFIGS},U+2500` },
  // The one face here that is a distance field, for the exhibits about what only a field can do.
  code: { from: join(sources, 'Geist-Black.ttf'), keep: 'U+0020-007E', as: ['--msdf', 'em-size=48'] },
  // The Arabic alphabet with its marks and figures.
  arabic: {
    from: join(fixtures, 'amiri-1.002/Amiri-Regular.ttf'),
    keep: 'U+0020,U+060C,U+061F,U+0621-063A,U+0640-0652,U+0660-0669',
  },
  hebrew: {
    from: join(sources, 'NotoSansHebrew-Regular.ttf'),
    keep: 'U+0020-0040,U+05B0-05BC,U+05BE,U+05C1-05C2,U+05D0-05EA,U+05F3-05F4',
  },
  devanagari: {
    from: join(fixtures, 'noto-sans-devanagari/NotoSansDevanagari.ttf'),
    keep: 'U+0020-002F,U+0901-0903,U+0905-0939,U+093C-094D,U+0950,U+0964-096F',
  },
  thai: { from: join(sources, 'NotoSansThai-Regular.ttf'), keep: 'U+0020-002F,U+0E01-0E3A,U+0E3F-0E5B' },
  // Both kana, and the characters of the opening of a novel.
  japanese: {
    from: join(sources, 'mplus1p-regular.ttf'),
    keep: `U+0020-007E,U+3001-3003,U+300C-300F,U+3041-3096,U+30A1-30FC,U+FF01,U+FF08-FF09,U+FF1F,${only('吾輩猫名前無今日見東京当生文字町地図本人山川水火木金土月年時大小中')}`,
  },
  korean: {
    from: join(fixtures, 'noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf'),
    keep: `U+0020-003F,U+3001-3002,${only(KOREAN)}`,
  },
  chinese: {
    from: join(sources, 'NotoSansCJKsc-Regular.otf'),
    keep: `U+0020-003F,U+3001-3002,U+300A-300F,U+FF01,U+FF0C,U+FF1A-FF1B,U+FF1F,${only(CHINESE)}`,
  },
  icons: {
    from: join(fixtures, 'font-awesome-free-6.7.2/fa-solid-900.ttf'),
    keep: 'U+F001,U+F004-F005,U+F013,U+F015,U+F030,U+F04B-F04C,U+F06C-F06D,U+F084,U+F0C2,U+F0E0,U+F0E7,U+F0F3,U+F135,U+F13D,U+F14E,U+F185-F186,U+F1D8,U+F1FC,U+F2DC,U+F3A5,U+F52D,U+F6FC',
  },
  pixels: { from: join(sources, 'vt323-regular.ttf'), keep: 'U+0020-007E', as: ['--bitmap', '16,24,32'] },
};

/** What the browser sets, outside the canvas. Neither has letters whose shaping a browser needs help with. */
const PAGE: Readonly<Record<string, string>> = {
  'page-text': FONTS.inter!.from,
  'page-code': FONTS.mono!.from,
};

const args = process.argv.slice(2);
const check = args.includes('--check');
const asked = args.filter((one) => !one.startsWith('--'));
const run = promisify(execFile);
const wanted = asked.length > 0 ? asked : [...Object.keys(FONTS), ...Object.keys(PAGE), 'one-letter'];
const names = wanted.filter((name) => name in FONTS);
for (const name of check ? [] : wanted.filter((one) => one in PAGE)) {
  const output = join(app, 'assets', `${name}.ttf`);
  const tables = '--drop-tables+=GPOS,GSUB,GDEF,DSIG,MVAR,STAT';
  const kept = name === 'page-text' ? ['--layout-features=kern'] : [tables];
  await run('hb-subset', [PAGE[name]!, `--unicodes=${EFIGS}`, '--no-hinting', ...kept, `--output-file=${output}`]);
  console.log(name, (await stat(output)).size);
}
// A font of one full stop, the smallest there is to bake: src/bake.ts asks Glyph with it what a format is called.
if (!check && wanted.includes('one-letter')) {
  const output = join(app, 'assets/one-letter.ttf');
  await run('hb-subset', [
    FONTS.inter!.from,
    '--unicodes=U+002E',
    '--no-hinting',
    '--drop-tables+=GPOS,GSUB,GDEF,DSIG,MVAR,STAT,name,post',
    `--output-file=${output}`,
  ]);
  console.log('one-letter', (await stat(output)).size);
}
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let name = names.shift(); name !== undefined; name = names.shift()) {
      const { from, keep, as = slug } = FONTS[name]!;
      const output = join(app, 'assets', `${name}.font.glb`);
      await run(process.execPath, [
        join(root, 'packages/glyph/bin/glyph.js'),
        'bake',
        '--input',
        from,
        '--output',
        output,
        '--unicodes',
        keep,
        ...as,
        ...(OUTLINED.includes(name) ? ['--outlines'] : []),
        ...(check ? ['--check'] : ['--force']),
      ]);
      console.log(name, (await stat(output)).size);
    }
  }),
);

/** Every character written anywhere on the site has to be in one of the fonts. */
const held = new Set<number>();
for (const { keep } of Object.values(FONTS))
  for (const range of keep.split(',')) {
    const [from, to = from] = range
      .replace('U+', '')
      .split('-')
      .map((hex) => Number.parseInt(hex, 16));
    for (let one = from!; one <= to!; one += 1) held.add(one);
  }
const islands = join(app, 'src/islands');
for (const file of await readdir(islands))
  for (const one of new Set(await readFile(join(islands, file), 'utf8')))
    if (one > '~' && !held.has(one.codePointAt(0)!)) throw new Error(`${file} writes ${one}, which no font here has`);
