/** What a frame was rendered for: one proxy, showing one scene, under one lease. */
export type GlyphFrameTicket = Readonly<{
  proxy: string;
  scene: string;
  lease: number;
}>;

/**
 * Decides, at the moment a frame is delivered, whether it is still the frame its proxy is waiting for.
 *
 * One host renders several scenes in turn and hands each frame to a proxy. A frame is rendered under a ticket the
 * proxy issued when it took its lease; the proxy accepts a frame only while that ticket is the one it holds. A frame
 * that arrives after the lease ended, after the proxy was given another scene, or under a ticket issued to another
 * proxy is dropped, however it got there and in whatever order.
 */
export class GlyphFrameGate {
  #proxy: string;
  #lease = 0;
  #open: GlyphFrameTicket | undefined;

  constructor(proxy: string) {
    this.#proxy = proxy;
  }

  /** Begin a lease on a scene. Every ticket issued before this one stops being accepted. */
  admit(scene: string): GlyphFrameTicket {
    this.#lease += 1;
    this.#open = Object.freeze({ proxy: this.#proxy, scene, lease: this.#lease });
    return this.#open;
  }

  /** The lease ended: nothing is accepted until the next `admit`. */
  close(): void {
    this.#open = undefined;
  }

  accepts(ticket: GlyphFrameTicket): boolean {
    const open = this.#open;
    return (
      open !== undefined && ticket.proxy === open.proxy && ticket.scene === open.scene && ticket.lease === open.lease
    );
  }
}
