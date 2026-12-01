import { describe, expect, it } from 'vitest';

import { GlyphFrameGate, type GlyphFrameTicket } from './frame-ticket';

/** A proxy as the host sees it: a gate, and a record of what was drawn into it. */
function proxy(name: string) {
  const gate = new GlyphFrameGate(name);
  const drawn: string[] = [];
  /** What the element does with a delivered frame: draw it only if its ticket is the one held. */
  const deliver = (ticket: GlyphFrameTicket, pixels: string) => {
    if (gate.accepts(ticket)) drawn.push(pixels);
  };
  return { gate, drawn, deliver };
}

describe('glyph frame gate', () => {
  it('draws the frames rendered under the ticket a proxy holds', () => {
    const cubes = proxy('cubes');
    const ticket = cubes.gate.admit('object-showcase');

    cubes.deliver(ticket, 'cubes 1');
    cubes.deliver(ticket, 'cubes 2');

    expect(cubes.drawn).toEqual(['cubes 1', 'cubes 2']);
  });

  it('never draws a frame rendered for another proxy, in whatever order two arrive in one task', () => {
    const cubes = proxy('cubes');
    const physics = proxy('physics');
    const forCubes = cubes.gate.admit('object-showcase');
    const forPhysics = physics.gate.admit('physics');

    // The host renders two scenes in one task. A presenter that applies them late, swapped, or both to both.
    const frames = [
      { ticket: forPhysics, pixels: 'physics 1' },
      { ticket: forCubes, pixels: 'cubes 1' },
      { ticket: forPhysics, pixels: 'physics 2' },
      { ticket: forCubes, pixels: 'cubes 2' },
    ];
    for (const { ticket, pixels } of frames.toReversed()) {
      cubes.deliver(ticket, pixels);
      physics.deliver(ticket, pixels);
    }

    expect(cubes.drawn).toEqual(['cubes 2', 'cubes 1']);
    expect(physics.drawn).toEqual(['physics 2', 'physics 1']);
  });

  it('drops a frame that arrives after its proxy was given another scene', () => {
    const box = proxy('box');
    const first = box.gate.admit('object-showcase');
    const second = box.gate.admit('physics');

    box.deliver(first, 'cubes, late');
    box.deliver(second, 'physics');

    expect(box.drawn).toEqual(['physics']);
  });

  it('drops a frame that arrives after the lease ended, and one from the lease before a new one', () => {
    const box = proxy('box');
    const first = box.gate.admit('physics');
    box.gate.close();
    box.deliver(first, 'after the lease');
    expect(box.drawn).toEqual([]);

    // The same scene again is a new lease: a frame still in flight from the old one is not this one's.
    const again = box.gate.admit('physics');
    box.deliver(first, 'from the old lease');
    box.deliver(again, 'from the new lease');
    expect(box.drawn).toEqual(['from the new lease']);
  });

  it('does not accept a ticket that only looks like its own', () => {
    const cubes = proxy('cubes');
    const other = proxy('other');
    cubes.gate.admit('physics');
    // Another proxy on the same scene and the same lease number.
    const lookalike = other.gate.admit('physics');

    cubes.deliver(lookalike, 'the other box');

    expect(cubes.drawn).toEqual([]);
  });
});
