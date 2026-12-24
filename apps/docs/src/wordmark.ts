/**
 * "Glyph" as Glyph lays it out in Inter Black at 100 units, two units tighter than the font: each letter's pen position
 * and its outline, baseline at 0 and y down. It is written out here so the phone page needs neither the text engine nor
 * a font to draw it.
 */
export const WORDMARK: readonly { readonly x: number; readonly d: string }[] = [
  {
    x: 0,
    d: 'M37.5 1.6Q27.1 1.6 19.6 -3.1Q12.1 -7.7 8 -16Q4 -24.3 4 -35.4Q4 -46.1 8.2 -54.5Q12.3 -62.9 20.1 -67.8Q27.9 -72.6 38.9 -72.6Q53.5 -72.6 61.3 -65.8Q69.1 -59 71.7 -46.7L51.4 -45.9Q50.5 -51.2 47.6 -54Q44.7 -56.9 39.1 -56.9Q31.9 -56.9 28 -51Q24.1 -45.1 24.1 -35.4Q24.1 -25.8 27.8 -19.9Q31.6 -14.1 39.5 -14.1Q45 -14.1 48.3 -16.9Q51.6 -19.6 52.3 -24.6L39 -24.6L39 -37.6L71.9 -37.6L71.9 0L60.5 0L59.9 -9.1Q57.1 -4.1 51.2 -1.3Q45.2 1.6 37.5 1.6Z',
  },
  {
    x: 74.4,
    d: 'M22 0Q14.2 0 9.9 -3.9Q5.6 -7.8 5.6 -16.6L5.6 -71L25 -71L25 -18.8Q25 -16 26.3 -14.8Q27.6 -13.7 30 -13.7L32.9 -13.7L32.9 0L22 0Z',
  },
  {
    x: 102.7,
    d: 'M11.5 15L11.5 1.3L19.3 1.3Q21.7 1.3 22.8 0.6Q24 -0.1 24.7 -2L25.4 -3.8L20.5 -3.8L2 -54L21.4 -54L31.3 -22L40.5 -54L59.9 -54L39.9 4Q37.8 10 34.2 12.5Q30.5 15 23.9 15L11.5 15Z',
  },
  {
    x: 160.6,
    d: 'M5.6 15L5.6 -54L24.5 -54L24.8 -46Q27.1 -50.5 31.2 -52.9Q35.2 -55.2 40.4 -55.2Q47.6 -55.2 52.6 -51.6Q57.6 -48 60.2 -41.7Q62.8 -35.3 62.8 -27Q62.8 -18.8 60.1 -12.4Q57.5 -6 52.5 -2.4Q47.4 1.2 40.2 1.2Q35.3 1.2 31.3 -1.2Q27.3 -3.6 25 -7.8L25 15L5.6 15ZM33.9 -12.7Q38.1 -12.7 40.5 -16.6Q42.9 -20.4 42.9 -27Q42.9 -33.6 40.5 -37.5Q38.1 -41.3 33.9 -41.3Q29.7 -41.3 27.3 -37.7Q25 -34.1 25 -27Q25 -20 27.3 -16.3Q29.6 -12.7 33.9 -12.7Z',
  },
  {
    x: 223.6,
    d: 'M5.6 0L5.6 -71L25 -71L25 -48.4Q27.3 -51.8 31 -53.5Q34.6 -55.2 39 -55.2Q48.3 -55.2 52.9 -49.5Q57.5 -43.7 57.5 -34.7L57.5 0L38.1 0L38.1 -30.4Q38.1 -35.2 36.8 -37.7Q35.5 -40.3 32 -40.3Q25 -40.3 25 -29.8L25 0L5.6 0Z',
  },
];
/** Where the word sits in the picture both the page's still drawing and its live one fill: x, y, width, height. */
export const FRAME = [-22, -142, 330, 230] as const;
/** Descender, baseline, x-height and capitals: what a letter is drawn between. */
export const GUIDES = [15, 0, -54, -71] as const;
