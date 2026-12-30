/**
 * A deterministic, synthetic receiver session: four players, three sync taps in the lobby, then one full
 * round. It stands in for the parts that can't be recorded alone (a round needs four players), and it
 * deliberately contains what the analysis must cope with:
 *
 * - one lost game event (a gap in seq);
 * - a meeting that ends twice, as Impostor's own vote timer causes with an ∞ voting time, with Ada's
 *   early "Missed" vote overwritten by her real one;
 * - a 3 s EDA dropout, and a slow arm tilt that must not register as a tap;
 * - sync taps with known delays: EmotiBit messages arrive EMOTIBIT_LAG_MS after real time, utterances
 *   start VOICE_LAG_MS after the chat that marks the tap;
 * - a skin-conductance response and a heart-rate rise starting ~2.5 s after Bo votes for Ada, the wearer.
 *
 * The lines come out in arrival order, exactly as the receiver would have written them.
 */

export const T0 = Date.UTC(2026, 9, 5, 20, 0, 0);
export const EMOTIBIT_LAG_MS = 180;
export const VOICE_LAG_MS = 120;
export const DEVICE = "/EmotiBit/0";
export const LOBBY = "GNIGHT";
export const TAPS_S = [15, 25, 35];
/** When Bo votes for Ada, and when her body responds. */
export const ACCUSED_S = 122;
export const RESPONSE_S = 124.5;

const PLAYERS = {
  Ada: { id: 0, name: "Ada", color: "Red", discord: "100000000000000001" },
  Bo: { id: 1, name: "Bo", color: "Blue", discord: "100000000000000002" },
  Cy: { id: 2, name: "Cy", color: "Green", discord: "100000000000000003" },
  Di: { id: 3, name: "Di", color: "Yellow", discord: "100000000000000004" },
};
type Name = keyof typeof PLAYERS;
const seat = (n: Name) => ({ id: PLAYERS[n].id, name: n, color: PLAYERS[n].color });
const roster = () => (Object.keys(PLAYERS) as Name[]).map((n) => ({ ...seat(n), impostor: n === "Bo", role: n === "Bo" ? "Impostor" : "Crewmate" }));

export interface SyntheticOptions {
  /** Stop the recording at this many seconds (default 240); stopping before 130 leaves the round unfinished. */
  endS?: number;
}

export function syntheticSession(options: SyntheticOptions = {}): string {
  const endS = options.endS ?? 240;
  const rand = mulberry32(42);
  const lines: { rx: number; line: Record<string, unknown> }[] = [];
  const at = (s: number) => T0 + Math.round(s * 1000);

  // --- game events, as the plugin posts them (rx a few ms after ts) -------------------------------------
  let seq = 0;
  const game = (s: number, type: string, data: Record<string, unknown>) => {
    seq++;
    if (seq === 13) seq++; // one event lost in transit
    if (s > endS) return;
    const ts = at(s);
    lines.push({ rx: ts + 2, line: { ts: iso(ts), seq, game: LOBBY, type, data, rx: iso(ts + 2), src: "game" } });
  };
  game(5, "game.created", { host: "Ada" });
  game(6, "lobby.joined", { player: { client: 1, name: "Ada" } });
  game(8, "lobby.joined", { player: { client: 2, name: "Bo" } });
  game(9, "lobby.joined", { player: { client: 3, name: "Cy" } });
  game(10, "lobby.joined", { player: { client: 4, name: "Di" } });
  TAPS_S.forEach((s, i) => game(s, "chat", { from: seat("Ada"), message: `sync ${i + 1}` }));
  game(45, "game.started", { roster: roster() });
  game(80, "player.murdered", { killer: seat("Bo"), victim: seat("Cy") });
  game(95, "meeting.called", { by: seat("Di"), body: seat("Cy"), trigger: "body" });
  game(110, "meeting.vote", { voter: seat("Ada"), kind: "Missed" }); // Impostor's timer fires early...
  game(110.1, "meeting.ended", { isTie: true });
  game(120, "meeting.vote", { voter: seat("Di"), for: seat("Bo"), kind: "Player" }); // ...then real votes land
  game(ACCUSED_S, "meeting.vote", { voter: seat("Bo"), for: seat("Ada"), kind: "Player" });
  game(124, "meeting.vote", { voter: seat("Ada"), for: seat("Bo"), kind: "Player" });
  game(126, "player.exiled", { player: seat("Bo") });
  game(126.05, "meeting.ended", { exiled: seat("Bo"), isTie: false });
  game(130, "game.ended", { reason: "CrewmatesByVote", roster: roster() });
  game(140, "lobby.left", { player: seat("Cy"), isBan: false });

  // --- voice: one line per utterance, posted a second after the speaker stops -------------------------
  const voice = (who: Name, startS: number, seconds: number) => {
    const start = at(startS);
    const rx = start + seconds * 1000 + 1000 + 20;
    if (rx > at(endS)) return;
    lines.push({
      rx,
      line: {
        type: "utterance",
        user: PLAYERS[who].discord,
        name: who,
        start: iso(start),
        duration: seconds,
        file: `voice/${iso(start).replace(/[:.]/g, "-")}-${PLAYERS[who].discord}.ogg`,
        rx: iso(rx),
        src: "voice",
      },
    });
  };
  for (const s of TAPS_S) voice("Ada", s + VOICE_LAG_MS / 1000, 0.6);
  voice("Di", 100, 4);
  voice("Bo", 105, 3);
  voice("Ada", 110, 3);

  // --- EmotiBit, as the Oscilloscope relays it: one OSC message per stream per ~100 ms packet ---------
  const emotibit = (stream: string, sampleTimesS: number[], value: (s: number) => number) => {
    const messages = new Map<number, number[]>();
    for (const s of sampleTimesS) {
      if (s < 2 || s > endS - 1) continue;
      if (stream === "EDA" && s >= 200 && s < 203) continue; // dropout
      const packet = Math.ceil(s * 10) / 10; // sent at the next 100 ms boundary
      messages.set(packet, [...(messages.get(packet) ?? []), value(s)]);
    }
    for (const [packet, args] of messages) {
      const rx = at(packet) + EMOTIBIT_LAG_MS + Math.round((rand() - 0.5) * 20);
      lines.push({ rx, line: { address: `${DEVICE}/${stream}`, args: args.map((a) => Math.fround(a)), rx: iso(rx), src: "emotibit" } });
    }
  };
  const every = (hz: number) => Array.from({ length: Math.floor(endS * hz) }, (_, i) => i / hz);

  const scr = (s: number, onset: number, amp: number) => {
    if (s < onset) return 0;
    const rise = Math.min(1, (s - onset) / 1.5);
    return amp * rise * Math.exp(-Math.max(0, s - onset - 1.5) / 4);
  };
  emotibit("EDA", every(15), (s) => 2 + 0.05 * Math.sin(s / 20) + scr(s, 96.5, 0.3) + scr(s, RESPONSE_S, 0.6) + (rand() - 0.5) * 0.01);
  emotibit("PPG:IR", every(25), (s) => 100000 + 2000 * Math.sin(2 * Math.PI * 1.25 * s));
  emotibit("SCR:FREQ", every(3), () => 2);

  const tilt = (s: number) => (s < 60 ? 0 : s < 70 ? (s - 60) / 20 : 0.5); // slow, must not count as a tap
  const tap = (s: number) => (TAPS_S.some((t) => Math.abs(s - t) < 0.02) ? 1 : 0);
  emotibit("ACC:X", every(25), (s) => tilt(s) + 1.5 * tap(s) + (rand() - 0.5) * 0.04);
  emotibit("ACC:Y", every(25), (s) => (rand() - 0.5) * 0.04);
  emotibit("ACC:Z", every(25), (s) => 1 - tilt(s) / 2 + 2.5 * tap(s) + (rand() - 0.5) * 0.04);

  // Heart rate: one value per beat; ~75 bpm, rising toward 95 after the accusation.
  const beats: number[] = [];
  for (let s = 2; s < endS; s += 60 / bpm(s)) beats.push(s);
  for (const s of beats) {
    const rx = at(s) + EMOTIBIT_LAG_MS + 50;
    if (rx <= at(endS)) lines.push({ rx, line: { address: `${DEVICE}/HR`, args: [Math.fround(bpm(s))], rx: iso(rx), src: "emotibit" } });
  }
  // The device reports each skin-conductance response once its peak is detected.
  for (const [onset, amp] of [[96.5, 0.3], [RESPONSE_S, 0.6]]) {
    const rx = at(onset + 1.5) + EMOTIBIT_LAG_MS;
    if (rx > at(endS)) continue;
    lines.push({ rx, line: { address: `${DEVICE}/SCR:AMP`, args: [Math.fround(amp)], rx: iso(rx), src: "emotibit" } });
    lines.push({ rx, line: { address: `${DEVICE}/SCR:RIS`, args: [1.5], rx: iso(rx), src: "emotibit" } });
  }

  lines.sort((a, b) => a.rx - b.rx);
  return lines.map((l) => JSON.stringify(l.line)).join("\n") + "\n";
}

function bpm(s: number) {
  const lift = s < RESPONSE_S ? 0 : 20 * Math.exp(-((s - RESPONSE_S - 3) ** 2) / 50);
  return 75 + lift;
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- A synthetic band night: two bands sending to OpenX ---------------------------------------------------
//
// Ten minutes of two bands, as OpenX rows (each message's body and its arrival), in arrival order:
//
// - B01 runs the test sketch: no clock messages, and it reaches the hub only after its clock is set, so its first
//   20 s of readings wait with no `t` and arrive together. Its lead is unplugged for a minute, one message is lost,
//   and two are delivered twice.
// - B02 runs the firmware: clock messages, 10 s of readings before its first sync, a two-minute outage whose
//   backlog arrives after it reconnects, a `gap` event, poor contact, settling, and USB at the end, after which it
//   sends its status only. One message is delivered twice.
//
// Every sample's true time is kept, so a reader can be checked against it.

export interface BandRow {
  arrival: number;
  body: Record<string, unknown>;
}

export interface BandTruth {
  band: string;
  stream: string;
  /** True UTC of each sample the reader should end up with, ascending (ms), and its value. */
  t: number[];
  v: number[];
}

export interface SyntheticBandNight {
  rows: BandRow[];
  truth: BandTruth[];
  duplicates: number;
  lost: Record<string, number>;
}

export const BAND_SECONDS = 600;
/** B02's outage, in seconds after T0. Its backlog arrives from the end of it. */
export const OUTAGE_S = [200, 320];
/** B01's lead comes out, and B02's contact goes poor, in these stretches. */
export const LEAD_OUT_S = [300, 360];
export const POOR_S = [400, 430];
export const USB_FROM_S = 540;

export function syntheticBandNight(): SyntheticBandNight {
  const rand = mulberry32(7);
  const rows: BandRow[] = [];
  const truth = new Map<string, BandTruth>();
  const keep = (band: string, stream: string, t: number, v: number) => {
    const key = `${band}/${stream}`;
    let s = truth.get(key);
    if (!s) truth.set(key, s = { band, stream, t: [], v: [] });
    s.t.push(t);
    s.v.push(v);
  };
  const T0_US = T0 * 1000;
  // Each band booted a few seconds before T0, so band time at T0 is 3 s; UTC = T0 + (bt − 3 s) + a fixed offset.
  const BT0 = 3_000_000;
  const utcOf = (bt: number) => T0_US + (bt - BT0);
  const btAt = (s: number) => BT0 + Math.round(s * 1_000_000);
  const at = (s: number) => T0 + Math.round(s * 1000);

  type Built = { body: Record<string, unknown>; samples: [string, number, number][] };
  const envelope = (band: string, boot: number, seq: number, type: string) => ({ src: "band", band, boot, seq, type, session: null });

  /** One second of a series, from s−1 to s: `n` samples `dt` µs apart, valued by `value`. */
  const series = (name: string, s: number, n: number, dt: number, timed: boolean, value: (k: number, tS: number) => number | null) => {
    const bt = btAt(s - 1);
    const v = Array.from({ length: n }, (_, k) => value(k, s - 1 + (k * dt) / 1e6));
    return { s: name, bt, t: timed ? utcOf(bt) : null, dt, v };
  };
  const samplesOf = (d: { s: string; bt: number; dt: number; v: (number | null)[] }[]) =>
    d.flatMap((x) => x.v.flatMap((v, k): [string, number, number][] => (v === null ? [] : [[x.s, utcOf(x.bt + k * x.dt) / 1000, v]])));

  // --- B01, on the test sketch ---
  {
    const band = "B01", boot = 3;
    let seq = 0;
    const SYNC_S = 20, CONNECT_S = 21;
    const queued: Built[] = [];
    const send = (b: Built, arrival: number) => {
      rows.push({ arrival, body: b.body });
      for (const [stream, t, v] of b.samples) keep(band, stream, t, v);
    };
    for (let s = 1; s <= BAND_SECONDS; s++) {
      const timed = s > SYNC_S;
      const out = s >= LEAD_OUT_S[0] && s < LEAD_OUT_S[1];
      const d = [
        series("EDA:LEAD", s, 8, 125_000, timed, (k, tS) => (s === 50 && k === 3 ? null : out ? 0.01 : 2 + 0.1 * Math.sin(tS / 30))),
        series("PPG:GRN", s, 100, 10_000, timed, (_, tS) => Math.round(120000 + 2000 * Math.sin(2 * Math.PI * 1.2 * tS))),
        series("ACC:ACT", s, 2, 500_000, timed, () => Math.round((20 + rand() * 5) * 10) / 10),
        series("THERM", s, 1, 1_000_000, timed, () => Math.round((33 + s / 600) * 100) / 100),
      ];
      const body = {
        ...envelope(band, boot, ++seq, "data"),
        clock: timed ? { src: "ntp", age: s - SYNC_S } : { src: "none" },
        d,
      };
      const built = { body, samples: samplesOf(d) };
      if (s === 400) continue; // built, never sent: lost
      if (s < CONNECT_S) queued.push(built);
      else {
        send(built, at(s) + 60 + Math.round(rand() * 20));
        if (s === 100 || s === 101) rows.push({ arrival: at(s) + 2000, body }); // redelivered
      }
      if (s === CONNECT_S) {
        // On connect: hello, its status, then everything that waited.
        rows.push({ arrival: at(s) + 20, body: { ...envelope(band, boot, ++seq, "event"), kind: "hello", bt: btAt(s), t: utcOf(btAt(s)), fw: TEST_SKETCH_FW } });
        queued.forEach((q, k) => send(q, at(s) + 40 + k * 20));
      }
      if (s % 15 === 0) {
        const status = {
          ...envelope(band, boot, ++seq, "status"),
          bat: Math.round((90 - s / 100) * 10) / 10,
          mv: 3900,
          crate: -20,
          usb: false,
          rssi: -50,
          link: "mqtt",
          contact: out ? "open" : "ok",
          site: "lead",
          backlog: 0,
          fw: TEST_SKETCH_FW,
        };
        if (s < CONNECT_S) queued.push({ body: status, samples: [] });
        else rows.push({ arrival: at(s) + 70, body: status });
      }
    }
  }

  // --- B02, on the firmware ---
  {
    const band = "B02", boot = 7;
    let seq = 0;
    const SYNC_S = 10, FW = "1.2.0";
    const backlog: Built[] = [];
    const send = (b: Built, arrival: number) => {
      rows.push({ arrival, body: b.body });
      for (const [stream, t, v] of b.samples) keep(band, stream, t, v);
    };
    const offline = (s: number) => s >= OUTAGE_S[0] && s < OUTAGE_S[1];
    rows.push({ arrival: at(0) + 30, body: { ...envelope(band, boot, ++seq, "event"), kind: "hello", bt: btAt(0), t: null, fw: FW } });
    let nextBeat = 0.4;
    for (let s = 1; s <= BAND_SECONDS; s++) {
      const timed = s > SYNC_S;
      if (s === SYNC_S + 1) {
        // The first sync burst: eight raw clock points, a few hundred microseconds of noise each.
        for (let k = 0; k < 8; k++) {
          const bt = btAt(SYNC_S) + k * 50_000;
          rows.push({
            arrival: at(SYNC_S) + 10 + k * 50,
            body: { ...envelope(band, boot, ++seq, "clock"), bt, utc: utcOf(bt) + Math.round((rand() - 0.5) * 400), rtt: 20 + Math.round(rand() * 10), off: 0, ppm: 1.5, server: "time.cloudflare.com" },
          });
        }
      }
      if (s === OUTAGE_S[1]) {
        // Back online: hello, then the backlog oldest-first, interleaved with the live message below.
        rows.push({ arrival: at(s) + 10, body: { ...envelope(band, boot, ++seq, "event"), kind: "hello", bt: btAt(s), t: utcOf(btAt(s)), fw: FW } });
        backlog.forEach((b, k) => send(b, at(s) + 30 + k * 50));
        backlog.length = 0;
      }
      if (s === OUTAGE_S[1] + 5) {
        rows.push({
          arrival: at(s) + 40,
          body: { ...envelope(band, boot, ++seq, "event"), kind: "gap", bt: btAt(s), t: utcOf(btAt(s)), from: utcOf(btAt(250)), to: utcOf(btAt(260)), streams: ["PPG:GRN"] },
        });
      }
      if (s === USB_FROM_S) {
        rows.push({ arrival: at(s) + 15, body: { ...envelope(band, boot, ++seq, "event"), kind: "usb_on", bt: btAt(s), t: utcOf(btAt(s)) } });
      }
      if (s < USB_FROM_S) {
        const poor = s >= POOR_S[0] && s < POOR_S[1];
        const beats: { s: string; bt: number; t: number | null; dt: number; v: number[] }[] = [];
        while (nextBeat < s) {
          const bt = btAt(nextBeat);
          beats.push({ s: "HR", bt, t: timed ? utcOf(bt) : null, dt: 0, v: [72 + Math.round(rand() * 6)] });
          nextBeat += 0.8;
        }
        const d = [
          series("EDA", s, 20, 50_000, timed, (_, tS) => (poor ? 0.03 : 4 + 0.2 * Math.sin(tS / 20))),
          ...beats,
          series("ACC:ACT", s, 2, 500_000, timed, () => Math.round((15 + rand() * 5) * 10) / 10),
          series("THERM", s, 1, 1_000_000, timed, () => 34),
          series("SCR:FREQ", s, 1, 1_000_000, timed, () => 3),
        ];
        const body = { ...envelope(band, boot, ++seq, "data"), clock: timed ? { src: "ntp", err: 4.1, age: s - SYNC_S } : { src: "none" }, d };
        const built = { body, samples: samplesOf(d) };
        if (offline(s)) backlog.push(built);
        else {
          send(built, at(s) + 50 + Math.round(rand() * 20));
          if (s === 150) rows.push({ arrival: at(s) + 3000, body }); // redelivered
        }
      }
      if (s % 15 === 0) {
        const status = {
          ...envelope(band, boot, ++seq, "status"),
          bat: Math.round((80 - s / 120) * 10) / 10,
          mv: 3850,
          crate: s >= USB_FROM_S ? 40 : -22,
          usb: s >= USB_FROM_S,
          rssi: -55,
          link: "mqtt",
          wrist: true,
          contact: s >= POOR_S[0] && s < POOR_S[1] ? "poor" : "ok",
          site: "wrist",
          settling: s < 120,
          board_c: 31,
          radio: "on",
          backlog: offline(s) ? 1200 : 0,
          fw: FW,
        };
        if (offline(s)) backlog.push({ body: status, samples: [] });
        else rows.push({ arrival: at(s) + 70, body: status });
      }
    }
  }

  rows.sort((a, b) => a.arrival - b.arrival);
  const out = [...truth.values()].map((s) => {
    const order = s.t.map((_, k) => k).sort((a, b) => s.t[a] - s.t[b]);
    return { ...s, t: order.map((k) => s.t[k]), v: order.map((k) => s.v[k]) };
  });
  return { rows, truth: out, duplicates: 3, lost: { B01: 1, B02: 0 } };
}

/** The test sketch's name for itself, as its `status` and `hello` carry it. */
const TEST_SKETCH_FW = "telemetrytest";
