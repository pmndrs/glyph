import type { CodecScalarType } from '../../config/codec.js';

export type ScalarArray = Float32Array | Uint32Array | Uint16Array;

/** The host copy of one retained buffer that records are read back from. */
export interface RecordBuffer {
  readonly array: ScalarArray;
  readonly vectorWidth: number;
  readonly writes: WriteLog;
}

interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** A draw looked at every frame needs one upload; a few more cover draws that skipped a frame. */
const LOGGED_UPLOADS = 4;

/**
 * The bytes the last few uploads to one retained buffer wrote. Uploads are its only writes, so what a reader derived
 * from bytes outside them still holds.
 */
export class WriteLog {
  readonly #ranges: (readonly ByteRange[])[] = [];
  uploads = 0;

  /** Keeps `ranges`, which cover every byte of the upload and must not change afterwards. */
  add(ranges: readonly ByteRange[]): void {
    this.#ranges[this.uploads % LOGGED_UPLOADS] = ranges;
    this.uploads += 1;
  }

  /** What every upload after the first `seen` wrote, or undefined for a reader older than the log. */
  since(seen: number): readonly ByteRange[] | undefined {
    const missed = this.uploads - seen;
    if (missed > LOGGED_UPLOADS) return undefined;
    return Array.from({ length: missed }, (_, at) => this.#ranges[(seen + at) % LOGGED_UPLOADS]!).flat();
  }
}

export function scalarArray(scalarType: CodecScalarType, byteLength: number): ScalarArray {
  if (scalarType === 'f32') return new Float32Array(byteLength / 4);
  return scalarType === 'u32' ? new Uint32Array(byteLength / 4) : new Uint16Array(byteLength / 2);
}

/** What derives state from the records `[start, end)` of `lane`, `stride` values each. */
export interface RecordReader<Lane extends ScalarArray> {
  use(lane: Lane, start: number, end: number, stride: number): void;
}

/**
 * Gives a reader the records of one draw that it has not read yet: those written since the last look and those the
 * run gained at its ends. After a look older than the log the run is read whole.
 */
export class UnreadRecords<Lane extends ScalarArray> {
  readonly #buffer: RecordBuffer;
  readonly #reader: RecordReader<Lane> | undefined;
  #seen = 0;
  #start = 0;
  #end = 0;

  constructor(buffer: RecordBuffer, reader?: RecordReader<Lane>) {
    this.#buffer = buffer;
    this.#reader = reader;
  }

  /** Reads what is unread of the run `[start, end)`, some of it perhaps twice, and says whether there was any. */
  read(start: number, end: number): boolean {
    const { array, vectorWidth, writes } = this.#buffer;
    const seen = this.#seen;
    const from = Math.max(start, this.#start);
    const to = Math.min(end, this.#end);
    this.#seen = writes.uploads;
    this.#start = start;
    this.#end = end;
    if (from === start && to === end && seen === writes.uploads) return false;
    const recordBytes = vectorWidth * array.BYTES_PER_ELEMENT;
    const written = from < to ? writes.since(seen) : undefined;
    const ranges = written?.map((range) => ({
      start: Math.max(from, Math.floor(range.start / recordBytes)),
      end: Math.min(to, Math.ceil(range.end / recordBytes)),
    }));
    let any = false;
    for (const unread of ranges === undefined
      ? [{ start, end }]
      : [{ start, end: from }, ...ranges, { start: to, end }]) {
      if (unread.start >= unread.end) continue;
      any = true;
      this.#reader?.use(array as Lane, unread.start, unread.end, vectorWidth);
    }
    return any;
  }
}

/**
 * Which effects the records of one MSDF draw use. Each record's answer is kept, so that a written record takes back
 * its old one and an effect is known to be gone without a look at the rest.
 */
export class EffectsInUse {
  /** The packed `[outline, shadow]` color lane; an alpha byte of zero means the effect is absent. */
  readonly #lane: RecordBuffer;
  #colors: UnreadRecords<Uint32Array>;
  /** The same bits per record of the run, each at its place modulo the length, a power of two the run fits in. */
  #flags = new Uint8Array(0);
  #start = 0;
  #end = 0;
  #outlines = 0;
  #shadows = 0;

  constructor(lane: RecordBuffer) {
    this.#lane = lane;
    this.#colors = new UnreadRecords(lane, this);
  }

  /** The effects of the run `[start, end)`: bit 0 an outline, bit 1 a shadow. */
  in(start: number, end: number): number {
    if (end - start > this.#flags.length) {
      this.#flags = new Uint8Array(1 << (32 - Math.clz32(end - start - 1)));
      this.#colors = new UnreadRecords(this.#lane, this);
      this.#outlines = this.#shadows = 0;
    } else {
      // Records that left the run take their answers along.
      for (let record = this.#start; record < Math.min(this.#end, start); record += 1) this.#put(record, 0);
      for (let record = Math.max(this.#start, end); record < this.#end; record += 1) this.#put(record, 0);
    }
    this.#start = start;
    this.#end = end;
    this.#colors.read(start, end);
    return (this.#outlines === 0 ? 0 : 1) | (this.#shadows === 0 ? 0 : 2);
  }

  /** @internal What {@link in} has its unread records read by. */
  use(lane: Uint32Array, start: number, end: number, stride: number): void {
    for (let record = start; record < end; record += 1) {
      const outline = lane[record * stride]! >>> 24 === 0 ? 0 : 1;
      this.#put(record, outline | (lane[record * stride + 1]! >>> 24 === 0 ? 0 : 2));
    }
  }

  #put(record: number, flags: number): void {
    const at = record & (this.#flags.length - 1);
    const old = this.#flags[at]!;
    if (old === flags) return;
    this.#flags[at] = flags;
    this.#outlines += (flags & 1) - (old & 1);
    this.#shadows += (flags >> 1) - (old >> 1);
  }
}
