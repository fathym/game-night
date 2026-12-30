/**
 * Sample series that grow without being copied. A long night holds tens of millions of samples, and a plain array
 * that grows is copied into a bigger one each time, leaving the old one behind as garbage: in a four-hour night with
 * eight bands that garbage alone took the process past a gigabyte. So a series is filled in fixed-size chunks while
 * it's read, and joined once into exactly-sized typed arrays when the night is finished.
 */

/** A series starts small, and each new chunk doubles, up to this many numbers. */
const FIRST_CHUNK = 256;
const MAX_CHUNK = 1 << 16;

/** Numbers appended in chunks that are filled, never copied. */
export class Chunks {
  #full: Float64Array[] = [];
  #fullLength = 0;
  #current = new Float64Array(FIRST_CHUNK);
  #n = 0;

  push(x: number) {
    if (this.#n === this.#current.length) {
      this.#full.push(this.#current);
      this.#fullLength += this.#current.length;
      this.#current = new Float64Array(Math.min(this.#current.length * 2, MAX_CHUNK));
      this.#n = 0;
    }
    this.#current[this.#n++] = x;
  }

  get length() {
    return this.#fullLength + this.#n;
  }

  /** All of it, in one exactly-sized array. The chunks are let go. */
  join(): Float64Array {
    const out = new Float64Array(this.length);
    let at = 0;
    for (const c of this.#full) {
      out.set(c, at);
      at += c.length;
    }
    out.set(this.#current.subarray(0, this.#n), at);
    this.#full = [];
    this.#fullLength = 0;
    this.#current = new Float64Array(0);
    this.#n = 0;
    return out;
  }
}

/** Sample times ascending, keeping each value with its time. Out-of-order arrivals and a band's backlog need it. */
export function sortByTime(t: Float64Array, v: Float64Array): { t: Float64Array; v: Float64Array } {
  let sorted = true;
  for (let i = 1; i < t.length && sorted; i++) sorted = t[i] >= t[i - 1];
  if (sorted) return { t, v };
  const order = new Uint32Array(t.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  order.sort((a, b) => t[a] - t[b] || a - b);
  const st = new Float64Array(t.length), sv = new Float64Array(v.length);
  for (let i = 0; i < order.length; i++) {
    st[i] = t[order[i]];
    sv[i] = v[order[i]];
  }
  return { t: st, v: sv };
}

/** A stream while its night is read. */
export interface StreamBuilder {
  device: string;
  stream: string;
  messages: Chunks;
  t: Chunks;
  v: Chunks;
}

export function streamBuilder(device: string, stream: string): StreamBuilder {
  return { device, stream, messages: new Chunks(), t: new Chunks(), v: new Chunks() };
}
