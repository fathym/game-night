/**
 * The band's messages (band/FIRMWARE.md, "Messages"), read into the session model. A band stamps every sample on
 * its own clock and sends, per series, `bt` (band time of the first sample, µs since boot), `t` (the same instant
 * in UTC µs, null until the boot's first clock sync) and `dt` (the measured sample interval, µs). Samples are
 * placed from those, never from arrival times or nominal rates.
 *
 * Also read: the test sketch the bands run until their firmware does (band/telemetrytest). It sends a subset of
 * the same messages: no `clock` messages, a `status` without `wrist` or `settling`, and only the `hello`,
 * `usb_on`, `usb_off` and `low_battery` events.
 *
 * `(band, boot, seq)` is unique, so it drops duplicates and finds lost messages exactly. Identity comes from the
 * message's `band`, never from IoT Hub's device ID.
 */
import type { ClockSample } from "./parse.ts";
import { streamBuilder, type StreamBuilder } from "./samples.ts";

export interface BandStatus {
  /** Arrival: a status carries no time of its own. */
  at: number;
  bat?: number;
  mv?: number;
  crate?: number;
  usb?: boolean;
  rssi?: number;
  link?: string;
  wrist?: boolean;
  contact?: string;
  site?: string;
  settling?: boolean;
  backlog?: number;
  fw?: string;
}

export interface BandEvent {
  kind: string;
  /** The band's stamp when the event has one, else its arrival. */
  at: number;
  boot: number;
  detail: Record<string, unknown>;
}

export interface BandBoot {
  boot: number;
  messages: number;
  firstSeq: number;
  lastSeq: number;
  /** Sequence numbers between the first and the last seen that never arrived. */
  lost: number;
  /** Connections to the hub, counted from `hello` events. */
  connects: number;
}

export interface BandRecord {
  band: string;
  /** The device name its streams carry. */
  device: string;
  /** From `status` or `hello`: a firmware version, or `telemetrytest` for the test sketch. */
  firmware?: string;
  boots: BandBoot[];
  messages: number;
  duplicates: number;
  statuses: BandStatus[];
  events: BandEvent[];
  /** Samples sent before their boot's first clock sync, placed from band time. */
  untimedSamples: number;
  /** Untimed samples whose boot never synced, so nothing places them. They are left out. */
  unplacedSamples: number;
}

/** A message whose newest sample is older than this when it arrives was sent from the band's backlog. */
export const BACKLOG_MS = 10_000;
/** Untimed samples are placed from the clock points within this long (band time) of a boot's first one. */
const EARLY_POINTS_US = 60_000_000;

interface Series {
  s: string;
  bt: number;
  t: number | null;
  dt: number;
  v: unknown[];
}

interface ClockPoint {
  bt: number;
  utc: number;
  weight: number;
}

interface BootState {
  boot: number;
  seqs: Set<number>;
  first: number;
  last: number;
  connects: number;
  /** From `clock` messages: the band's own sync points. */
  syncPoints: ClockPoint[];
  /** From timed `data` series: each one's `bt` beside its `t`, kept only for the boot's first minute. */
  dataPoints: ClockPoint[];
  earliestDataBt: number;
  /** `first`: the first series of its stream in its message, which counts the message for that stream. */
  untimed: { series: Series; arrival: number; first: boolean }[];
}

interface BandState {
  band: string;
  firmware?: string;
  boots: Map<number, BootState>;
  messages: number;
  duplicates: number;
  statuses: BandStatus[];
  events: BandEvent[];
  untimed: number;
  unplaced: number;
}

export function bandDevice(band: string) {
  return `band:${band}`;
}

export class BandCollector {
  #bands = new Map<string, BandState>();
  #clock: ClockSample[] = [];

  /** `streams` is the session's own map, shared with the other senders. */
  constructor(readonly streams: Map<string, StreamBuilder>, readonly collectClock: boolean) {}

  /** Undefined when read, "duplicate" when already seen, otherwise what was wrong with it. */
  add(o: Record<string, unknown>, arrival: number): string | undefined {
    const band = typeof o.band === "string" && o.band ? o.band : undefined;
    if (!band || typeof o.boot !== "number" || typeof o.seq !== "number" || typeof o.type !== "string") {
      return "band message without band, boot, seq or type";
    }
    const state = this.#band(band);
    const boot = this.#boot(state, o.boot);
    if (boot.seqs.has(o.seq)) {
      state.duplicates++;
      return "duplicate";
    }
    boot.seqs.add(o.seq);
    boot.first = Math.min(boot.first, o.seq);
    boot.last = Math.max(boot.last, o.seq);
    state.messages++;

    switch (o.type) {
      case "data":
        return this.#data(state, boot, o, arrival);
      case "clock":
        return this.#syncPoint(boot, o);
      case "status":
        this.#status(state, o, arrival);
        return;
      case "event":
        return this.#event(state, boot, o, arrival);
      default:
        return `band message of unknown type ${JSON.stringify(o.type)}`;
    }
  }

  /** Places what waited for a clock, and returns each band's record. Band clock samples go into `clock`. */
  finish(clock: ClockSample[]): BandRecord[] {
    for (const state of this.#bands.values()) {
      for (const boot of state.boots.values()) this.#placeUntimed(state, boot);
    }
    clock.push(...this.#clock);
    return [...this.#bands.values()].sort((a, b) => a.band.localeCompare(b.band)).map((state) => ({
      band: state.band,
      device: bandDevice(state.band),
      firmware: state.firmware,
      boots: [...state.boots.values()].sort((a, b) => a.boot - b.boot).map((b) => ({
        boot: b.boot,
        messages: b.seqs.size,
        firstSeq: b.first,
        lastSeq: b.last,
        lost: b.last - b.first + 1 - b.seqs.size,
        connects: b.connects,
      })),
      messages: state.messages,
      duplicates: state.duplicates,
      statuses: state.statuses,
      events: state.events.sort((a, b) => a.at - b.at),
      untimedSamples: state.untimed,
      unplacedSamples: state.unplaced,
    }));
  }

  #data(state: BandState, boot: BootState, o: Record<string, unknown>, arrival: number): string | undefined {
    if (!Array.isArray(o.d)) return "band data without d";
    let newest = -Infinity;
    let problem: string | undefined;
    const seen = new Set<string>(); // a message can carry several series of one stream, such as one per beat
    for (const raw of o.d) {
      const series = readSeries(raw);
      if (!series) {
        problem = "band data with an unreadable series";
        continue;
      }
      const first = !seen.has(series.s);
      seen.add(series.s);
      if (series.t === null) {
        boot.untimed.push({ series, arrival, first });
        continue;
      }
      keepEarly(boot, { bt: series.bt, utc: series.t, weight: 1 });
      newest = Math.max(newest, this.#place(state.band, series, series.t, arrival, first));
    }
    if (this.collectClock && Number.isFinite(newest)) {
      this.#clock.push({ sender: bandDevice(state.band), arrival, stamp: newest, backlog: arrival - newest > BACKLOG_MS });
    }
    return problem;
  }

  /** Adds a series' samples from its UTC start; returns its newest sample's time, in ms. */
  #place(band: string, series: Series, tUs: number, arrival: number, countMessage: boolean): number {
    const device = bandDevice(band);
    const key = `${device}/${series.s}`;
    let s = this.streams.get(key);
    if (!s) {
      s = streamBuilder(device, series.s);
      this.streams.set(key, s);
    }
    if (countMessage) s.messages.push(arrival);
    for (let k = 0; k < series.v.length; k++) {
      const value = series.v[k];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      s.t.push((tUs + k * series.dt) / 1000);
      s.v.push(value);
    }
    return (tUs + (series.v.length - 1) * series.dt) / 1000;
  }

  #syncPoint(boot: BootState, o: Record<string, unknown>): string | undefined {
    if (typeof o.bt !== "number" || typeof o.utc !== "number") return "band clock message without bt or utc";
    const rtt = typeof o.rtt === "number" && o.rtt > 0 ? o.rtt : undefined;
    boot.syncPoints.push({ bt: o.bt, utc: o.utc, weight: rtt ? 1 / (rtt * rtt) : 1 });
  }

  #status(state: BandState, o: Record<string, unknown>, arrival: number) {
    const num = (k: string) => (typeof o[k] === "number" ? o[k] as number : undefined);
    const bool = (k: string) => (typeof o[k] === "boolean" ? o[k] as boolean : undefined);
    const str = (k: string) => (typeof o[k] === "string" ? o[k] as string : undefined);
    const status: BandStatus = {
      at: arrival,
      bat: num("bat"),
      mv: num("mv"),
      crate: num("crate"),
      usb: bool("usb"),
      rssi: num("rssi"),
      link: str("link"),
      wrist: bool("wrist"),
      contact: str("contact"),
      site: str("site"),
      settling: bool("settling"),
      backlog: num("backlog"),
      fw: str("fw"),
    };
    if (status.fw) state.firmware = status.fw;
    state.statuses.push(status);
  }

  #event(state: BandState, boot: BootState, o: Record<string, unknown>, arrival: number): string | undefined {
    if (typeof o.kind !== "string") return "band event without kind";
    if (o.kind === "hello") boot.connects++;
    if (o.kind === "hello" && typeof o.fw === "string") state.firmware = o.fw;
    const detail: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      if (!ENVELOPE.has(k)) detail[k] = v;
    }
    const at = typeof o.t === "number" ? o.t / 1000 : arrival;
    state.events.push({ kind: o.kind, at, boot: boot.boot, detail });
  }

  /**
   * Samples sent before the boot's first sync carry only band time. The band's offset from UTC, `utc − bt`, is
   * taken from its earliest clock points: its own sync points when it sends them, else its first timed series.
   * Band time never jumps, so over the minute or so before a sync the offset holds to well under a millisecond.
   */
  #placeUntimed(state: BandState, boot: BootState) {
    if (boot.untimed.length === 0) return;
    const points = (boot.syncPoints.length ? boot.syncPoints : boot.dataPoints).sort((a, b) => a.bt - b.bt);
    const samples = (s: Series) => s.v.filter((x) => typeof x === "number" && Number.isFinite(x)).length;
    if (points.length === 0) {
      for (const u of boot.untimed) state.unplaced += samples(u.series);
      return;
    }
    const early = points.filter((p) => p.bt <= points[0].bt + EARLY_POINTS_US);
    const weight = early.reduce((n, p) => n + p.weight, 0);
    const offset = early.reduce((n, p) => n + p.weight * (p.utc - p.bt), 0) / weight;
    for (const u of boot.untimed) {
      state.untimed += samples(u.series);
      this.#place(state.band, u.series, u.series.bt + offset, u.arrival, u.first);
    }
  }

  #band(band: string): BandState {
    let state = this.#bands.get(band);
    if (!state) {
      state = { band, boots: new Map(), messages: 0, duplicates: 0, statuses: [], events: [], untimed: 0, unplaced: 0 };
      this.#bands.set(band, state);
    }
    return state;
  }

  #boot(state: BandState, boot: number): BootState {
    let b = state.boots.get(boot);
    if (!b) {
      b = {
        boot,
        seqs: new Set(),
        first: Infinity,
        last: -Infinity,
        connects: 0,
        syncPoints: [],
        dataPoints: [],
        earliestDataBt: Infinity,
        untimed: [],
      };
      state.boots.set(boot, b);
    }
    return b;
  }
}

/** Keeps a timed series' clock point only while it is among the boot's earliest, so a long night holds a minute's worth. */
function keepEarly(boot: BootState, p: ClockPoint) {
  if (p.bt < boot.earliestDataBt) {
    boot.earliestDataBt = p.bt;
    boot.dataPoints = boot.dataPoints.filter((q) => q.bt <= p.bt + EARLY_POINTS_US);
  }
  if (p.bt <= boot.earliestDataBt + EARLY_POINTS_US) boot.dataPoints.push(p);
}

/** The fields every band message carries, left out of an event's detail. */
const ENVELOPE = new Set(["src", "band", "boot", "seq", "type", "session", "kind", "bt", "t"]);

function readSeries(raw: unknown): Series | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.s !== "string" || typeof r.bt !== "number" || typeof r.dt !== "number" || !Array.isArray(r.v)) return undefined;
  if (r.t !== null && typeof r.t !== "number") return undefined;
  return { s: r.s, bt: r.bt, t: r.t as number | null, dt: r.dt, v: r.v };
}
