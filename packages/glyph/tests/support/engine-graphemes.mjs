/**
 * The shipped engine's extended grapheme-cluster boundaries of a mounted `Text`, first and last included,
 * read the only way an application can: one `boundary(position, 'grapheme')` query per grapheme.
 */
export function findEngineGraphemeBoundaries(text, length) {
  const boundaries = [0];
  let offset = 0;
  while (offset < length) {
    const { end } = text.boundary({ offset, affinity: 'downstream' }, 'grapheme');
    if (end <= offset) throw new Error(`the engine's grapheme at offset ${String(offset)} is empty`);
    boundaries.push(end);
    offset = end;
  }
  return boundaries;
}
