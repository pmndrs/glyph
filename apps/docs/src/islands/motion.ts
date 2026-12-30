import { n, type IslandData } from './kinds.js';

/** Every step before the letters are free, which is the same each time. */
const taken = (options: string, place = ''): string => `const word = three.createText({
${options}
});
${place}scene.add(word);
glyph.shape();
const [letters] = word.split();
scene.add(letters);
word.visible = false;
`;

export const motion: IslandData = {
  slug: 'motion',
  title: 'Motion',
  about: 'Use glyph transforms and shader inputs to animate text while preserving its layout.',
  drawing: 'gate',
  exhibits: [
    {
      slug: 'circle',
      title: 'On a circle',
      summary: 'Place each laid-out glyph on a circle and rotate it to follow the tangent.',
      use: 'Badges, dials, seals, a loader with something to say.',
      note: 'Letters spread at the rim and crowd inside it. Add letterSpacing on a small ring.',
      params: [n('radius', 3.2, 1.8, 4.2), n('speed', 0.3, -2, 2, 0.05)],
      show: /makeRotationZ|setMatrixAt|const turn/gu,
      code: `${taken(`  font: serif,
  text: 'round and round the letters go · ',
  style: { fontSize: 1.45 },`)}
const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin }, i) => {
    const turn = drawnOrigin.x / $radius + time * $speed;
    at.makeRotationZ(-turn).setPosition(
      7 + Math.sin(turn) * $radius,
      -4.4 + Math.cos(turn) * $radius,
      0.4,
    );
    letters.setMatrixAt(i, at);
  });
}`,
      covers: '',
    },
    {
      slug: 'ribbon',
      title: 'On a ribbon',
      summary: 'Offset glyph origins along a wave and rotate each glyph to follow its local slope.',
      use: 'Flags, banners, titles that float, text on a road.',
      note: 'Turn each letter to the slope under it, or the line looks broken.',
      params: [n('swing', 1.3, 0, 2.4), n('speed', 2, 0, 6, 0.1)],
      show: /makeRotationY|setMatrixAt|const (?:run|z|slope)\b/gu,
      code: `${taken(
        `  font: black,
  text: 'WORDS IN THE WIND',
  style: { fontSize: 1.4, color: gold },`,
        `word.position.set(0, -4.6, 2);
`,
      )}
const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin: { x, y } }, i) => {
    const run = x * 0.8 - time * $speed;
    const z = Math.sin(run) * $swing;
    const slope = Math.cos(run) * 0.8 * $swing;
    at.makeRotationY(-Math.atan(slope)).setPosition(x, y, z);
    letters.setMatrixAt(i, at);
  });
}`,
      covers: '',
    },
    {
      slug: 'apart',
      title: 'Break apart',
      summary: 'Interpolate each glyph from a scatter position back to its original `drawnOrigin`.',
      use: 'Entrances, exits, a word that reacts to a hit.',
      note: 'drawnOrigin is where a letter began, so home is always known.',
      params: [n('reach', 2.6, 0, 5, 0.1)],
      show: /const (?:out|away)\b|pose\.|setMatrixAt/gu,
      code: `${taken(
        `  font: serif,
  text: 'Shatter',
  style: { fontSize: 3.6 },`,
        `word.position.set(1, -2.6, 0);
`,
      )}
const pose = new Object3D();
function frame(time) {
  const out = Math.max(0, Math.sin(time * 1.4)) ** 2;
  letters.measurements.forEach(({ drawnOrigin: { x, y } }, i) => {
    const away = out * $reach;
    pose.position.set(
      x + (i - 3) * away * 0.35,
      y + Math.sin(i * 2.4) * away,
      away * (1 + (i % 3) * 0.6),
    );
    pose.rotation.set(out * (i % 3), out * i, out * (i - 3) * 0.7);
    pose.updateMatrix();
    letters.setMatrixAt(i, pose.matrix);
  });
}`,
      covers: '',
    },
    {
      slug: 'orbit',
      title: 'Orbit',
      summary: 'Apply a rotating 3D transform to each glyph to move the text through depth.',
      use: 'Logos, a crown over a character, a name around a planet.',
      note: 'Text is seen from both sides, so the far letters read backwards.',
      params: [n('radius', 3.8, 2, 5), n('speed', 0.5, -2, 2, 0.05)],
      show: /pose\.|setMatrixAt|const turn/gu,
      code: `${taken(`  font: black,
  text: 'IN ORBIT · IN ORBIT · ',
  style: { fontSize: 1.7 },`)}
const pose = new Object3D();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin }, i) => {
    const turn = drawnOrigin.x / $radius + time * $speed;
    pose.position.set(
      7 + Math.sin(turn) * $radius,
      -5,
      Math.cos(turn) * $radius,
    );
    pose.rotation.y = turn;
    pose.updateMatrix();
    letters.setMatrixAt(i, pose.matrix);
  });
}`,
      covers: '',
    },
    {
      slug: 'flap',
      title: 'Split flap',
      summary: 'Stagger rotations by glyph index to animate characters independently in a split-flap display.',
      use: 'Scores, clocks, boards, any word that becomes another.',
      note: 'All the words are one text. Each line is a face of the board, and glyphAt() says which.',
      params: [n('speed', 0.45, 0.1, 1.5), n('delay', 0.08, 0, 0.25, 0.01)],
      show: /glyphAt|const (?:face|angle)\b|setMatrixAt|makeRotationX/gu,
      code: `${taken(
        `  font: mono,
  text: 'OSAKA\\nPARIS\\nCAIRO\\nDELHI',
  style: { fontSize: 4.2, lineHeight: 1 },`,
        `word.position.set(0.6, -5.4, 1.6);
`,
      )}
const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin: { x } }, i) => {
    const { line } = letters.glyphAt(i);
    const beat = time * $speed - (i % 5) * $delay - line;
    const face = ((beat % 4) + 4) % 4;
    const angle =
      Math.min(0, face * 8 - 1.57) + Math.max(0, face * 8 - 6.43);
    const [up, back] = [Math.cos(angle), Math.sin(angle)];
    at.makeRotationX(angle).setPosition(x, 1.4 - up * 1.4, -back * 1.4);
    if (face > 1) at.makeScale(0, 0, 0);
    letters.setMatrixAt(i, at);
  });
}`,
      covers: '',
    },
    {
      slug: 'words',
      title: 'Word by word',
      summary: 'Group glyphs by word index so all glyphs in a word animate together.',
      use: 'Titles, lyrics, captions that keep time with a voice.',
      note: 'Spaces are not letters, so count words with glyphAt() and not by hand.',
      params: [n('height', 7, 1, 12, 0.5), n('gap', 0.32, 0.05, 0.8, 0.01)],
      show: /glyphAt|const (?:since|fall)\b|setMatrixAt|makeTranslation/gu,
      code: `${taken(
        `  font: black,
  text: 'SAY IT\\nLIKE YOU\\nMEAN IT',
  style: { fontSize: 2.5, lineHeight: 1 },`,
        `word.position.set(0, -0.6, 0);
`,
      )}
const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin: { x, y } }, i) => {
    const { word: nth } = letters.glyphAt(i);
    const since = (time % 4) - nth * $gap;
    const fall = Math.exp(-since * 7) * Math.cos(since * 14);
    const z = since < 0 ? $height : Math.abs(fall) * $height;
    at.makeTranslation(x, y - (since < 0 ? 400 : 0), z);
    letters.setMatrixAt(i, at);
  });
}`,
      covers: '',
    },
    {
      slug: 'drum',
      title: 'Drum',
      summary: 'Map text lines onto a cylinder and rotate each glyph to face along the surface.',
      use: 'Pickers, credits, a wheel of choices.',
      note: 'One text holds every line, so the whole drum is drawn at once.',
      params: [n('radius', 3, 1.8, 4), n('speed', 0.5, -2, 2, 0.05)],
      show: /glyphAt|const turn|makeRotationX|setMatrixAt/gu,
      code: `${taken(
        `  font: serif,
  text: 'Monday\\nTuesday\\nWednesday\\nThursday\\nFriday\\nSaturday\\nSunday',
  style: { fontSize: 2.2 },`,
        `word.position.set(2, -5.2, 0);
`,
      )}
const at = new Matrix4();
function frame(time) {
  letters.measurements.forEach(({ drawnOrigin: { x } }, i) => {
    const { line } = letters.glyphAt(i);
    const turn = (line / 7) * Math.PI * 2 - time * $speed;
    at.makeRotationX(turn).setPosition(
      x,
      -Math.sin(turn) * $radius,
      Math.cos(turn) * $radius,
    );
    // The far side is hidden.
    if (Math.cos(turn + 0.6) < 0.2) at.makeScale(0, 0, 0);
    letters.setMatrixAt(i, at);
  });
}`,
      covers: '',
    },
    {
      slug: 'ripple',
      title: 'Ripple',
      summary: 'Animate a material’s `positionNode` to ripple text without recomputing line layout.',
      use: 'Water, wind, an answer to a tap.',
      note: 'The graphics card does the moving. The text is laid out once and never again.',
      params: [n('depth', 0.6, 0, 2), n('speed', 3, 0, 8, 0.1)],
      show: /const (?:far|crest)\b|positionNode/gu,
      code: `const ripple = defineTextMaterial(
  (context) => {
    const material = context.createDefaultMaterial();
    const far = distance(context.paragraphPosition.xy, vec2(7, -4));
    const crest = sin(far.mul(1.3).sub(time.mul($speed)));
    const lift = vec3(0, 0, crest.mul($depth));
    material.positionNode = context.position.add(lift);
    material.colorNode = mix(
      color(gold),
      color(white),
      crest.mul(0.5).add(0.5),
    );
    return material;
  },
  { boundsPadding: 2 },
);

<Text
  font={serif}
  material={ripple}
  constraints={{ width: { mode: 'exact', size: 14 } }}
  layout={{ maxLines: 6 }}
  style={{ fontSize: 1, lineHeight: 1.35 }}
>
  {copy}
</Text>`,
      covers: '',
    },
    {
      slug: 'letter-index',
      title: 'Letter by letter',
      summary: 'Enable `glyphInfo` to use `glyphIndex` in a material for per-glyph effects.',
      use: 'Waves, reveals and rainbows on long text, in one draw.',
      note: 'Turn on glyphInfo in the handle’s config. It is off to save memory.',
      params: [n('lift', 0.7, 0, 1.5)],
      show: /glyphIndex|positionNode|colorNode/gu,
      code: `const wave = defineTextMaterial(
  (context) => {
    const material = context.createDefaultMaterial();
    const index = float(context.glyphIndex);
    const beat = sin(index.mul(0.5).sub(time.mul(3)));
    material.positionNode = context.position.add(
      vec3(0, beat.mul($lift), 0),
    );
    if (context.kind === 'glyph')
      material.colorNode = mix(
        color(gold),
        color(white),
        beat.mul(0.5).add(0.5),
      );
    return material;
  },
  { boundsPadding: 1.5 },
);

<Text
  font={serif}
  material={wave}
  position={[0, -2.6, 0]}
  style={{
    fontSize: 1.75,
    decoration: { underline: true, thickness: 0.08 },
  }}
>
  Every letter counts
</Text>`,
      covers: '',
    },
  ],
};
