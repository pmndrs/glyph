import { assert, bench, group } from '@pmndrs/labs';

import {
  endFrame,
  createLabels,
  createParagraph,
  disposeLabels,
  disposeParagraph,
  editedText,
  createPublishedParagraph,
} from './fixture.ts';

group('common text operations @core', () => {
  bench('measure after text change @layout @measure @smoke', { batch: false }, function* () {
    const created = createParagraph();
    let iteration = 0;
    const glyphCount = yield () => {
      created.paragraph.text = editedText(iteration++);
      return created.paragraph.measure().glyphCount;
    };
    assert(glyphCount > 0, 'measurement must contain glyphs');
    disposeParagraph(created);
  });

  bench('publish after text change @layout @publication @smoke', { batch: false }, function* () {
    const created = createPublishedParagraph();
    let iteration = 0;
    const publishEdit = () => {
      created.paragraph.text = editedText(iteration++);
      created.scene.updateMatrixWorld(true);
      endFrame(created.scene);
      return created.textGroup.textCount;
    };
    // The first edit of a mounted Text is first-time work, measured in the cold suite; this workload times later edits.
    publishEdit();
    const textCount = yield publishEdit;
    assert.equal(created.paragraph.commitState().status, 'committed', 'scene traversal must publish the edit');
    assert.equal(textCount, 1);
    disposeParagraph(created);
  });

  bench('reflow after width change @layout @reflow @publication @smoke', { batch: false }, function* () {
    const created = createPublishedParagraph();
    let iteration = 0;
    const textCount = yield () => {
      iteration += 1;
      created.paragraph.constraints = { width: { mode: 'exact', size: 520 + iteration / 64 } };
      created.scene.updateMatrixWorld(true);
      endFrame(created.scene);
      return created.textGroup.textCount;
    };
    assert.equal(textCount, 1);
    assert.equal(created.paragraph.commitState().status, 'committed', 'scene traversal must publish the edit');
    disposeParagraph(created);
  });

  bench('publish after color change @style @publication @smoke', { batch: false }, function* () {
    const created = createPublishedParagraph();
    let alternate = false;
    const textCount = yield () => {
      alternate = !alternate;
      created.paragraph.style = { color: alternate ? '#f97316' : '#38bdf8', fontSize: 24 };
      created.scene.updateMatrixWorld(true);
      endFrame(created.scene);
      return created.textGroup.textCount;
    };
    assert.equal(textCount, 1);
    assert.equal(created.paragraph.commitState().status, 'committed', 'scene traversal must publish the edit');
    disposeParagraph(created);
  });

  bench('relayout after font-size change @layout @style @publication @smoke', { batch: false }, function* () {
    const created = createPublishedParagraph();
    let iteration = 0;
    const textCount = yield () => {
      iteration += 1;
      created.paragraph.style = { fontSize: 20 + iteration / 1024 };
      created.scene.updateMatrixWorld(true);
      endFrame(created.scene);
      return created.textGroup.textCount;
    };
    assert.equal(textCount, 1);
    assert.equal(created.paragraph.commitState().status, 'committed', 'scene traversal must publish the edit');
    disposeParagraph(created);
  });

  // A few microseconds sits at Labs' batching threshold, so the mode could differ between the two sides.
  bench('measure 100 unchanged labels @cached @measure @smoke', { batch: true }, function* () {
    const created = createLabels();
    const expectedGlyphs = created.labels.reduce((total, label) => total + label.measure().glyphCount, 0);
    const glyphCount = yield () => created.labels.reduce((total, label) => total + label.measure().glyphCount, 0);
    assert.equal(glyphCount, expectedGlyphs);
    disposeLabels(created);
  });
});
