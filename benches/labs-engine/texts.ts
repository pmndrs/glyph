/** Texts made from a seed, so every run and every arm shapes the same units and no long stretch repeats. */
import { fileURLToPath } from 'node:url';

export const UNITS = 10_000;

const latin =
  'the of and to in is that it was for on are as with they be at one have this from or had by hot but some what there we can out other were all your when up use word how said an each she which do their time if will way about many then them would write like so these her long make thing see him two has look more day could go come did my sound no most number who over know water than call first people may down side been now find any new work part take get place made live where after back little only round man year came show every good me give our under name very through just form much great think say help low line before turn cause same mean differ move right boy old too does tell sentence set three want air well also play small end put home read hand port large spell add even land here must big high such follow act why ask men change went light kind off need house picture try us again animal point mother world near build self earth father Affluent office waffle WAVE AWAY Type Yours Tokyo, fjord, difficult flow. Really? "Quoted" (text) 1,024 2026: no;'.split(
    ' ',
  );
const arabic =
  'في من على إلى عن مع هذا هذه ذلك التي الذي كان كانت قال قد لا ما لم لن إن أن كل بعض بعد قبل بين تحت فوق عند حتى السلام عليكم ورحمة الله وبركاته الكتاب المدرسة اللغة العربية جميلة جدا مدينة كبيرة صغيرة طويل قصير الشمس القمر النجوم السماء الأرض البحر النهر الجبل الشجرة الزهرة الطفل الرجل المرأة البيت الباب النافذة السيارة الطريق العالم الحياة العمل الوقت اليوم أمس غدا صباح مساء الخير لأنه لإنسان لآخر شيء سؤال جواب مستشفى مسؤول محمد السَّلَامُ عَلَيْكُمْ وَالْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ ١٢٣ ٤٥٦، نعم؟'.split(
    ' ',
  );
const devanagari =
  'नमस्ते दुनिया हिन्दी क्षेत्र ज्ञान प्रकाश विद्यालय पुस्तक भारत के की का में से को पर और है हैं था थी थे यह वह इस उस एक दो तीन क्या क्यों कैसे कहाँ जब तब अब यहाँ वहाँ लोग समय काम दिन रात सुबह शाम पानी घर रास्ता शहर गाँव बच्चा स्त्री पुरुष मित्र राष्ट्र संस्कृति स्वतंत्र कार्य सूर्य चन्द्र पृथ्वी आकाश समुद्र पर्वत वृक्ष फूल श्री कृष्ण धर्म कर्म सत्य अहिंसा शान्ति प्रेम हृदय दृष्टि सृष्टि मृत्यु बुद्धि शुद्ध उत्तर दक्षिण पूर्व पश्चिम अच्छा बड़ा छोटा लड़का लड़की पढ़ना लिखना ऑफ़िस ट्रेन। १२३ ४५६,'.split(
    ' ',
  );
const japanese =
  '春 夏 秋 冬 東 西 南 北 空 海 山 川 光 風 花 鳥 月 日 本 語 東京 大阪 京都 日本 世界 時間 文字 言葉 新聞 電車 学校 先生 学生 会社 仕事 です。 ます。 した。 して、 から まで より これは それは あれは という ことが できる ように なった ある いる ない カタカナ コンピューター フォント レイアウト 「引用」 （注） 、 。 ・ 1 2 3 A B'.split(
    ' ',
  );

export interface Workload {
  readonly font: string;
  /** Path of the font file. */
  readonly sfnt: string;
  /** ISO 15924. */
  readonly script: string;
  readonly rightToLeft: boolean;
  readonly text: string;
}

const fonts = new URL('../fixtures/fonts/', import.meta.url);
const file = (path: string) => fileURLToPath(new URL(path, fonts));

const inter = { font: 'inter', sfnt: file('inter-v4.1/Inter-Regular.ttf'), script: 'Latn', rightToLeft: false };

export const workloads = {
  'Latin prose': { ...inter, text: words(latin, ' ', 1) },
  'ASCII animation': { ...inter, text: animation() },
  'Arabic prose': {
    font: 'amiri',
    sfnt: file('amiri-1.002/Amiri-Regular.ttf'),
    script: 'Arab',
    rightToLeft: true,
    text: words(arabic, ' ', 2),
  },
  'Hindi prose': {
    font: 'noto-devanagari',
    sfnt: file('noto-sans-devanagari/NotoSansDevanagari.ttf'),
    script: 'Deva',
    rightToLeft: false,
    text: words(devanagari, ' ', 3),
  },
  'Japanese prose': {
    font: 'noto-cjk',
    sfnt: file('noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf'),
    script: 'Kana',
    rightToLeft: false,
    text: words(japanese, '', 4),
  },
} satisfies Record<string, Workload>;

export type WorkloadName = keyof typeof workloads;

export function tag(name: string): number {
  return new DataView(new TextEncoder().encode(name).buffer).getUint32(0);
}

export function units(text: string): Uint16Array {
  return Uint16Array.from(text, (character) => character.charCodeAt(0));
}

/** mulberry32: the same numbers from the same seed on every machine. */
export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function words(list: readonly string[], space: string, seed: number): string {
  const next = random(seed);
  let text = '';
  while (text.length < UNITS) text += list[Math.floor(next() * list.length)]! + space;
  return text.slice(0, UNITS);
}

/** Frames of a moving picture drawn in characters, 80 to a row. */
function animation(): string {
  const ramp = ' .:-=+*#%@';
  let text = '';
  for (let at = 0; at < UNITS; at += 1) {
    const x = at % 80;
    const y = Math.floor(at / 80) % 36;
    const time = Math.floor(at / 2_880);
    // Triangle waves: `Math.sin` may differ between engines in its last digit.
    const wave = (value: number) => Math.abs((((value % 2) + 2) % 2) - 1);
    const light = wave(x * 0.055 + time * 0.4) + wave(y * 0.1 - time * 0.23) + wave((x + y * 2) * 0.037);
    text += ramp[Math.min(9, Math.floor((light / 3) * 10))]!;
  }
  return text;
}
