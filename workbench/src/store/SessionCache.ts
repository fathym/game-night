/**
 * Parsed sessions, kept between calls because an MCP client asks follow-up questions about the same night. It is
 * bounded by the samples it holds, not by how many sessions: a four-hour night with eight bands holds about 25
 * million, and three of those would not fit in a small container.
 */
import type { Session } from "../session/parse.ts";

/** About one long night: four hours of eight bands at the firmware's full rate, and change. */
export const DEFAULT_MAX_SAMPLES = 30_000_000;
const MAX_ENTRIES = 10;

export function sampleCount(session: Session): number {
  let n = session.game.length + session.voice.length;
  for (const s of session.streams) n += s.v.length;
  return n;
}

export class SessionCache {
  #entries = new Map<string, { key: string; session: Session; samples: number }>();
  #held = 0;

  constructor(readonly maxSamples = DEFAULT_MAX_SAMPLES) {}

  /** The session cached under this name, if it was cached with the same key. */
  get(name: string, key: string): Session | undefined {
    const hit = this.#entries.get(name);
    if (!hit || hit.key !== key) return undefined;
    this.#entries.delete(name); // most recently used last
    this.#entries.set(name, hit);
    return hit.session;
  }

  /** Keeps it, dropping the least recently used until the rest fit. The newest is always kept. */
  set(name: string, key: string, session: Session) {
    this.delete(name);
    const samples = sampleCount(session);
    this.#entries.set(name, { key, session, samples });
    this.#held += samples;
    for (const [oldest] of this.#entries) {
      if (this.#entries.size <= 1 || (this.#held <= this.maxSamples && this.#entries.size <= MAX_ENTRIES)) break;
      this.delete(oldest);
    }
  }

  delete(name: string) {
    const entry = this.#entries.get(name);
    if (!entry) return;
    this.#held -= entry.samples;
    this.#entries.delete(name);
  }

  /** How many samples the cached sessions hold. */
  get held() {
    return this.#held;
  }
}
