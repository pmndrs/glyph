import { n, pick, type IslandData } from './kinds.js';

const refused = (style: string): string => `const label = three.createText({ font: inter, text: 'x' });
const said = attempt(() => {
  label.style = ${style};
});
const verdict = three.createText({
  font: black,
  text: said ? 'Refused' : 'Accepted',
  style: { fontSize: 1.7, color: gold },
});
const reason = three.createText({
  font: inter,
  text: said ?? 'Nothing was thrown.',
  constraints: { width: { mode: 'exact', size: 14 } },
  style: { fontSize: 0.85, lineHeight: 1.4 },
});
reason.position.set(0, -3, 0);
scene.add(verdict, reason);`;

export const errors: IslandData = {
  slug: 'errors',
  title: 'Errors',
  about: 'Identify invalid inputs, handle Glyph errors by code, and capture engine diagnostics.',
  drawing: 'ruin',
  exhibits: [
    {
      slug: 'input',
      title: 'Bad input',
      summary:
        'An invalid text update throws `GlyphInputError` and keeps the previous value. Read `path` to locate the input.',
      use: 'Text and sizes that come from people or files.',
      note: 'The text keeps its last good value, so nothing disappears.',
      params: [n('size', -1, -2, 3, 0.1)],
      code: `try {
  label.style = { fontSize: $size };
} catch (error) {
  if (!(error instanceof GlyphInputError)) throw error;
  report(error.path, error.message);
}`,
      demo: refused('{ fontSize: $size }'),
      covers: '#GlyphInputError',
    },
    {
      slug: 'colours',
      title: 'Refused colours',
      summary: 'Use six or eight hexadecimal digits, or four linear-light RGBA values, for `color`.',
      use: 'Finding out why a theme value was turned down.',
      note: 'Six or eight hex digits, or four numbers of linear light.',
      params: [pick('color', '#fff', '#fff', '#ffffff', 'gold', '#ffffff80')],
      code: `label.style = { color: '$color' };`,
      demo: refused("{ color: '$color' }"),
      covers: '',
    },
    {
      slug: 'codes',
      title: 'Error codes',
      summary: 'Check for a `GlyphError` and branch on its `code` when deciding whether to retry or report it.',
      use: 'Deciding in code whether to retry, replace or report.',
      note: 'Match on code. Messages may be reworded between versions.',
      params: [],
      code: `import { GlyphError } from '@pmndrs/glyph';

if (error instanceof GlyphError) {
  if (error.code === 'resource-unavailable') retry();
  else report(error.code, error.message);
}`,
      demo: `{['resource-unavailable', 'invalid-input', 'invalid-offset', 'layout-phase', 'engine-failed'].map((one, i) => <Text key={i} font={mono} position={[0, -i * 1.7, 0]} style={{ fontSize: 1.05, color: Math.floor(time * 0.8) % 5 === i ? gold : silver }}>{one}</Text>)}`,
      covers: '#GlyphError',
    },
    {
      slug: 'phase',
      title: 'Wrong moment',
      summary: 'Defer changes to layout inputs until after `onLayout` returns.',
      use: 'Fixing an onLayout callback that sets the text it listens to.',
      note: 'Do it after the callback, for example in the next frame.',
      params: [],
      code: `label.onLayout = (summary) => {
  // Throws GlyphLayoutPhaseError:
  // label.text = 'changed';

  queueMicrotask(() => {
    label.text = summary.lineCount + ' lines';
  });
};`,
      demo: `<Text font={serif} position={[0, -1, 0]} style={{ fontSize: 2.6 }}>Measure,</Text>
<Text font={serif} position={[0, -4.4, 0]} style={{ fontSize: 2.6, color: gold, opacity: Math.floor(time) % 2 ? 1 : 0.2 }}>then change</Text>`,
      covers: '#GlyphLayoutPhaseError',
    },
    {
      slug: 'engine',
      title: 'Engine faults',
      summary:
        'Pass a `GlyphEngineStatusError` to `glyphEngineStatusErrorDetails()` to collect diagnostics for a bug report.',
      use: 'Reporting a problem in Glyph itself.',
      note: 'You should never see one. If you do, please send the details.',
      params: [],
      code: `import {
  GlyphEngineStatusError,
  glyphEngineStatusErrorDetails,
} from '@pmndrs/glyph';

if (error instanceof GlyphEngineStatusError) {
  console.log(glyphEngineStatusErrorDetails(error));
}`,
      demo: `<Shape path={path('M0 0L5 3L4 5L9 6.5L8 8L14 9')} fill={null} stroke={gold} strokeWidth={0.14} strokeEnd={(time * 0.4) % 1.4} />`,
      covers: '#GlyphEngineStatusError #glyphEngineStatusErrorDetails',
    },
  ],
};
