/**
 * The continuous clock check (the repo README's "Clocks", and band/FIRMWARE.md's "Timing"). IoT Hub stamps every
 * message's arrival (`EnqueuedTime`) on one clock for every sender, so each sender's own stamps are checked against
 * it all night, with no taps.
 *
 * Each minute, take the 5th percentile of arrival − stamp. The fastest messages through the network sit at the low
 * end, so the low percentile follows the sender's clock rather than the network's delays. It must stay just after
 * zero: between −50 and +150 ms. A minute outside that is drift. A step of more than 100 ms from the sender's
 * previous minute is a jump.
 *
 * What each sender's stamp is: the game's `ts`; the voice bot's session events (an utterance is sent after it ends
 * and after its upload, so its arrival trails `start` by design); and each band's newest sample, live messages only
 * (a message from the backlog carries old samples on purpose).
 */
import type { ClockSample, SessionOrigin } from "./parse.ts";

/** The bound on each minute's 5th percentile of arrival − stamp, in ms (README, "Clocks"). */
export const CLOCK_BOUND_MS = { low: -50, high: 150 };
/** A step between a sender's minutes larger than this is a jump, in ms. */
export const CLOCK_JUMP_MS = 100;
/** The percentile taken each minute. */
export const CLOCK_PERCENTILE = 5;

const MAX_FLAGGED = 20;

export interface ClockMinute {
  minute: string;
  p5Ms: number;
  messages: number;
  problem?: "drift" | "jump" | "drift and jump";
}

export interface ClockSenderReport {
  sender: string;
  minutes: number;
  messages: number;
  /** Band messages from the backlog, left out. */
  backlogSkipped: number;
  /** Across this sender's minutes: the lowest, middle and highest of each minute's 5th percentile. */
  p5Ms?: { lowest: number; median: number; highest: number };
  flaggedMinutes: number;
  /** The first flagged minutes, at most 20. */
  flagged: ClockMinute[];
}

export interface ClockReport {
  status: "ok" | "warning" | "not checked";
  note: string;
  senders: ClockSenderReport[];
}

export function checkClocks(samples: ClockSample[], source: SessionOrigin): ClockReport {
  if (source !== "openx") {
    return {
      status: "not checked",
      note: "Recorded before OpenX, so there's no common arrival clock to check each sender against. Sync taps stand in, for the EmotiBit.",
      senders: [],
    };
  }
  const bySender = new Map<string, ClockSample[]>();
  for (const s of samples) {
    const list = bySender.get(s.sender);
    if (list) list.push(s);
    else bySender.set(s.sender, [s]);
  }
  if (bySender.size === 0) return { status: "warning", note: "No sender stamped anything to check.", senders: [] };

  const senders = [...bySender.entries()].sort(([a], [b]) => senderOrder(a) - senderOrder(b) || a.localeCompare(b))
    .map(([sender, list]) => senderReport(sender, list));
  const flagged = senders.filter((s) => s.flaggedMinutes > 0);
  const range = `${CLOCK_BOUND_MS.low} to +${CLOCK_BOUND_MS.high} ms`;
  const note = flagged.length === 0
    ? `Every sender's clock stayed within ${range} of IoT Hub's arrival times, minute by minute: ${senders.map((s) => s.sender).join(", ")}.`
    : flagged.map((s) => `${s.sender}: ${s.flaggedMinutes} minute(s) flagged, first at ${s.flagged[0].minute} (${s.flagged[0].problem}, ${s.flagged[0].p5Ms} ms).`)
      .join(" ") + ` The bound is ${range}, and a jump is a step over ${CLOCK_JUMP_MS} ms.`;
  return { status: flagged.length ? "warning" : "ok", note, senders };
}

function senderReport(sender: string, list: ClockSample[]): ClockSenderReport {
  const live = list.filter((s) => !s.backlog);
  const byMinute = new Map<number, number[]>();
  for (const s of live) {
    const m = Math.floor(s.arrival / 60000);
    const deltas = byMinute.get(m);
    if (deltas) deltas.push(s.arrival - s.stamp);
    else byMinute.set(m, [s.arrival - s.stamp]);
  }
  const minutes: ClockMinute[] = [];
  let previous: number | undefined;
  for (const m of [...byMinute.keys()].sort((a, b) => a - b)) {
    const deltas = byMinute.get(m)!.sort((a, b) => a - b);
    const p5 = deltas[Math.min(deltas.length - 1, Math.max(0, Math.ceil(deltas.length * CLOCK_PERCENTILE / 100) - 1))];
    const drift = p5 < CLOCK_BOUND_MS.low || p5 > CLOCK_BOUND_MS.high;
    const jump = previous !== undefined && Math.abs(p5 - previous) > CLOCK_JUMP_MS;
    minutes.push({
      minute: new Date(m * 60000).toISOString(),
      p5Ms: Math.round(p5),
      messages: deltas.length,
      problem: drift && jump ? "drift and jump" : drift ? "drift" : jump ? "jump" : undefined,
    });
    previous = p5;
  }
  const flagged = minutes.filter((m) => m.problem);
  const p5s = minutes.map((m) => m.p5Ms).sort((a, b) => a - b);
  return {
    sender,
    minutes: minutes.length,
    messages: live.length,
    backlogSkipped: list.length - live.length,
    p5Ms: p5s.length ? { lowest: p5s[0], median: p5s[p5s.length >> 1], highest: p5s[p5s.length - 1] } : undefined,
    flaggedMinutes: flagged.length,
    flagged: flagged.slice(0, MAX_FLAGGED),
  };
}

function senderOrder(sender: string) {
  return sender === "game" ? 0 : sender === "voice bot" ? 1 : 2;
}
