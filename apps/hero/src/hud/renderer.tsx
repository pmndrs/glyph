import './styles.css';

import { useWorld } from 'koota/react';
import { useEffect, useState } from 'react';
import { Mode } from '../director/traits';
import { Caret } from '../editor/traits';
import { WORD_COUNT } from '../page/content';
import { Spread } from '../page/traits';
import { Quality } from '../quality/traits';

/** The live page's chrome, outside the canvas: a discreet readout, and a hint once the page is the visitor's. */
export function Hud() {
  const world = useWorld();
  const [readout, setReadout] = useState({ columns: 3, reflow: 0, frame: 0, lite: false, play: false });

  useEffect(() => {
    // Four times a second is as fast as a number can be read.
    const timer = setInterval(() => {
      const spread = world.get(Spread)!;
      const quality = world.get(Quality)!;
      // What a browser check needs to tell a step down from a stall: the tier, the resolution and whose page it is.
      const page = document.documentElement.dataset;
      page.heroTier = quality.tier;
      page.heroScale = quality.scale.toFixed(2);
      page.heroFrameMs = quality.frameMs.toFixed(1);
      page.heroBudgetMs = quality.budgetMs.toFixed(1);
      page.heroMode = world.get(Mode)!.kind;
      page.heroCaret = String(world.get(Caret)!.field);
      setReadout({
        columns: Math.round(spread.columns),
        reflow: spread.reflowMs,
        frame: quality.frameMs,
        lite: quality.tier === 'lite',
        play: world.get(Mode)!.kind === 'play',
      });
    }, 250);

    return () => clearInterval(timer);
  }, [world]);

  return (
    <>
      <p className="hero-readout" aria-live="off">
        {WORD_COUNT.toLocaleString('en')} words · {readout.columns} {readout.columns === 1 ? 'column' : 'columns'} ·
        reflow {readout.reflow.toFixed(1)} ms{readout.lite ? ' · lite' : ''}
      </p>
      <p className="hero-hint" data-shown={readout.play}>
        drag a gutter · fling the star · click to type · scroll to dive
      </p>
    </>
  );
}
