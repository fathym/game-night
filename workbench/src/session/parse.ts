/**
 * Turns a night's messages into a session model, one message at a time. Both readers feed the same builder:
 *
 * - the receiver's JSONL files (SessionStore), where each line carries the receiver's `rx` arrival stamp;
 * - OpenX's `Devices` rows (OpenXSource), where IoT Hub's `EnqueuedTime` is the arrival.
 *
 * The senders only stamp and send; this is where their messages become things you can analyze:
 *
 * - game messages → events on the plugin's clock (`ts`), the join key for everything game-related;
 * - voice messages → utterances placed at the voice bot's `start` stamp;
 * - session messages → the night's start and stop;
 * - band messages → per-stream sample series on the band's own clock (band.ts);
 * - EmotiBit lines (JSONL only) → per-stream sample series. Each OSC message carries every sample since the
 *   previous one, so periodic samples are spread back from the message's arrival at the stream's nominal rate.
 *
 * All times are milliseconds since the epoch. Duplicates, which a sender's retry can produce, are dropped by each
 * sender's own key.
 */
import { BandCollector, type BandRecord } from "./band.ts";
import { sortByTime, streamBuilder, type StreamBuilder } from "./samples.ts";
import { splitAddress, streamInfo } from "./streams.ts";

export interface GameEvent {
  seq: number;
  lobby: string;
  type: string;
  /** The plugin's stamp (`ts`). */
  t: number;
  /** Arrival: the receiver's `rx`, or IoT Hub's `EnqueuedTime`. */
  rx: number;
  data: Record<string, unknown>;
}

export interface Utterance {
  user: string;
  name: string;
  start: number;
  end: number;
  /** The audio file, or null when the voice bot couldn't upload it. */
  file: string | null;
  rx: number;
}

export interface Stream {
  device: string;
  stream: string;
  /** Arrival time of each message that carried samples of this stream. */
  messages: Float64Array;
  /** Sample times, ascending, and their values. */
  t: Float64Array;
  v: Float64Array;
}

export interface Issue {
  line: number;
  problem: string;
}

/** A night's start and stop, from the voice bot's session messages. */
export interface SessionBounds {
  id: string;
  /** The voice bot's stamps. */
  startedAt?: number;
  stoppedAt?: number;
  /** Whether the session was stopped with the command, or by the bot on its own. Never the stopper's ID. */
  stoppedBy?: "command" | "auto";
}

/** One sender's stamp beside its message's arrival, for the clock check (OpenX sessions only). */
export interface ClockSample {
  sender: string;
  arrival: number;
  stamp: number;
  /** A band's message sent from its backlog, whose stamp is old by design. */
  backlog?: boolean;
}

export type SessionOrigin = "jsonl" | "openx";

export interface Session {
  name: string;
  /** Where the messages came from: the receiver's file, or OpenX. */
  source: SessionOrigin;
  lines: number;
  game: GameEvent[];
  voice: Utterance[];
  streams: Stream[];
  bands: BandRecord[];
  session?: SessionBounds;
  issues: Issue[];
  issueCount: number;
  /** Messages dropped because the same message had already arrived. */
  duplicates: number;
  /** What the reader wants said about this session, such as what it couldn't check. */
  notes: string[];
  /** Each sender's stamps against their arrival. Empty for JSONL, which has no common arrival clock. */
  clock: ClockSample[];
  /** Earliest and latest arrival. */
  firstMs: number;
  lastMs: number;
}

const MAX_ISSUES = 25;

/** Builds one session from messages fed in arrival order. */
export class SessionBuilder {
  #session: Session;
  #streams = new Map<string, StreamBuilder>();
  #bands: BandCollector;
  #seen = new Set<string>();
  #sessionEvents: { type: string; id: string; t: number; by: unknown }[] = [];

  constructor(name: string, readonly source: SessionOrigin) {
    this.#session = {
      name,
      source,
      lines: 0,
      game: [],
      voice: [],
      streams: [],
      bands: [],
      issues: [],
      issueCount: 0,
      duplicates: 0,
      notes: [],
      clock: [],
      firstMs: Infinity,
      lastMs: -Infinity,
    };
    this.#bands = new BandCollector(this.#streams, source === "openx");
  }

  /** One receiver line: JSON with the receiver's `rx` arrival stamp. */
  addLine(row: string, lineNo: number) {
    row = row.trim();
    if (!row) return;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(row);
    } catch {
      this.#session.lines++;
      this.#issue(lineNo, "not valid JSON");
      return;
    }
    const rx = Date.parse(String(o.rx));
    if (Number.isNaN(rx)) {
      this.#session.lines++;
      this.#issue(lineNo, "missing or unreadable rx");
      return;
    }
    this.add(o, rx, lineNo);
  }

  /** One decoded message and its arrival time. */
  add(o: Record<string, unknown>, arrival: number, lineNo = this.#session.lines + 1) {
    const session = this.#session;
    session.lines++;
    if (arrival < session.firstMs) session.firstMs = arrival;
    if (arrival > session.lastMs) session.lastMs = arrival;

    if (o.src === "game") {
      const t = Date.parse(String(o.ts));
      if (Number.isNaN(t) || typeof o.type !== "string" || typeof o.seq !== "number") {
        return this.#issue(lineNo, "game line without ts, seq or type");
      }
      const lobby = typeof o.game === "string" ? o.game : "";
      if (this.#duplicate(`game|${lobby}|${o.seq}|${t}`)) return;
      session.game.push({
        seq: o.seq,
        lobby,
        type: o.type,
        t,
        rx: arrival,
        data: (o.data && typeof o.data === "object") ? o.data as Record<string, unknown> : {},
      });
      if (this.source === "openx") session.clock.push({ sender: "game", arrival, stamp: t });
    } else if (o.src === "voice") {
      const start = Date.parse(String(o.start));
      const duration = typeof o.duration === "number" ? o.duration : NaN;
      const fileOk = o.file === null || typeof o.file === "string";
      if (Number.isNaN(start) || Number.isNaN(duration) || typeof o.user !== "string" || !fileOk) {
        return this.#issue(lineNo, "voice line without start, duration, user or file");
      }
      if (this.#duplicate(`voice|${o.user}|${start}`)) return;
      session.voice.push({
        user: o.user,
        name: typeof o.name === "string" && o.name ? o.name : o.user,
        start,
        end: start + duration * 1000,
        file: o.file as string | null,
        rx: arrival,
      });
    } else if (o.src === "session") {
      const t = Date.parse(String(o.ts));
      if (Number.isNaN(t) || typeof o.session !== "string" || (o.type !== "session.started" && o.type !== "session.stopped")) {
        return this.#issue(lineNo, "session line without type, session or ts");
      }
      if (this.#duplicate(`session|${o.type}|${o.session}`)) return;
      this.#sessionEvents.push({ type: o.type, id: o.session, t, by: o.by });
      if (this.source === "openx") session.clock.push({ sender: "voice bot", arrival, stamp: t });
    } else if (o.src === "band") {
      const problem = this.#bands.add(o, arrival);
      if (problem === "duplicate") session.duplicates++;
      else if (problem) this.#issue(lineNo, problem);
    } else if (o.src === "emotibit" && this.source === "jsonl") {
      this.#emotibit(o, arrival, lineNo);
    } else if (o.src === "emotibit") {
      this.#issue(lineNo, "EmotiBit bridge message: no bridge sends to OpenX, so it isn't read");
    } else {
      this.#issue(lineNo, `unknown src ${JSON.stringify(o.src)}`);
    }
  }

  /** A row the reader couldn't turn into a message. */
  addProblem(lineNo: number, problem: string) {
    this.#session.lines++;
    this.#issue(lineNo, problem);
  }

  /** Something the reader wants said about this session, such as what it couldn't check. */
  note(text: string) {
    this.#session.notes.push(text);
  }

  /** The finished model. The builder isn't used again. */
  finish(): Session {
    const session = this.#session;
    session.bands = this.#bands.finish(session.clock);
    session.game.sort((a, b) => a.t - b.t || a.seq - b.seq);
    session.voice.sort((a, b) => a.start - b.start);
    // One stream at a time, so joining its chunks never needs more than that stream's room twice over.
    session.streams = [...this.#streams.values()]
      .sort((a, b) => a.device.localeCompare(b.device) || a.stream.localeCompare(b.stream))
      .map((b) => ({ device: b.device, stream: b.stream, messages: b.messages.join(), ...sortByTime(b.t.join(), b.v.join()) }));
    this.#streams.clear();
    session.clock.sort((a, b) => a.arrival - b.arrival);
    session.session = this.#bounds();
    if (session.lines === 0) session.firstMs = session.lastMs = NaN;
    return session;
  }

  #emotibit(o: Record<string, unknown>, rx: number, lineNo: number) {
    if (typeof o.address !== "string" || !Array.isArray(o.args)) {
      return this.#issue(lineNo, "emotibit line without address or args");
    }
    const values = o.args.filter((a): a is number => typeof a === "number" && Number.isFinite(a));
    const key = o.address;
    let s = this.#streams.get(key);
    if (!s) {
      const { device, stream } = splitAddress(key);
      s = streamBuilder(device, stream);
      this.#streams.set(key, s);
    }
    s.messages.push(rx);
    const info = streamInfo(s.stream);
    const step = info.kind === "periodic" && info.hz ? 1000 / info.hz : 0;
    for (let k = 0; k < values.length; k++) {
      s.t.push(rx - (values.length - 1 - k) * step);
      s.v.push(values[k]);
    }
  }

  /** The session named like this one, else the first one seen. */
  #bounds(): SessionBounds | undefined {
    if (this.#sessionEvents.length === 0) return undefined;
    const id = this.#sessionEvents.some((e) => e.id === this.#session.name) ? this.#session.name : this.#sessionEvents[0].id;
    const bounds: SessionBounds = { id };
    for (const e of this.#sessionEvents.filter((x) => x.id === id)) {
      if (e.type === "session.started") bounds.startedAt = e.t;
      else {
        bounds.stoppedAt = e.t;
        bounds.stoppedBy = e.by === "auto" ? "auto" : "command";
      }
    }
    return bounds;
  }

  #duplicate(key: string): boolean {
    if (this.#seen.has(key)) {
      this.#session.duplicates++;
      return true;
    }
    this.#seen.add(key);
    return false;
  }

  #issue(line: number, problem: string) {
    this.#session.issueCount++;
    if (this.#session.issues.length < MAX_ISSUES) this.#session.issues.push({ line, problem });
  }
}

/** A whole receiver file, already in memory. SessionStore reads files a line at a time instead. */
export function parseSession(text: string, name = "session"): Session {
  const builder = new SessionBuilder(name, "jsonl");
  const rows = text.split("\n");
  for (let i = 0; i < rows.length; i++) builder.addLine(rows[i], i + 1);
  return builder.finish();
}

