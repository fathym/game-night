/**
 * "Did everything record?" — a health report for one session: which streams arrived, at what rates, where they
 * dropped out, whether game events went missing, how the bands did, and how each sender's clock held up.
 *
 * Everything here is inference over what the senders sent; they stamp, send and decide nothing.
 */
import type { Session, Stream } from "./parse.ts";
import type { BandRecord, BandStatus } from "./band.ts";
import { splitGames } from "./games.ts";
import { checkClocks, type ClockReport } from "./clock.ts";
import { bandExpected, bandStreamInfo, EXPECTED_STREAMS, streamInfo } from "./streams.ts";
import { findSyncMarkers, isBandDevice, median, type SyncResult } from "./sync.ts";

export type Status = "ok" | "warning" | "absent";

export interface StreamReport {
  stream: string;
  label: string;
  unit: string;
  messages: number;
  messagesPerSecond: number;
  samplesPerSecond: number;
  expectedHz?: number;
  dropouts: number;
  longestDropoutSeconds: number;
  median?: number;
}

export interface BandReport {
  band: string;
  device: string;
  firmware?: string;
  boots: number;
  messages: number;
  duplicates: number;
  /** Messages that never arrived: gaps in each boot's sequence numbers. */
  lost: number;
  /** `gap` events: data the band itself discarded, with its time range. */
  gapEvents: number;
  /** Connections to the hub, from `hello` events. A token renewal reconnects too. */
  connects: number;
  streams: StreamReport[];
  missingExpected: string[];
  battery?: { first: number; last: number; lowest: number; lowWarnings: number };
  /** How many statuses reported each contact state. */
  contact?: Record<string, number>;
  /** Stretches that explain missing or odd readings without being faults: charging, contact, settling. */
  reasons: string[];
  untimedSamples: number;
  unplacedSamples: number;
}

export interface CheckReport {
  session: string;
  start: string;
  end: string;
  minutes: number;
  overall: "ok" | "warnings" | "problems";
  summary: string[];
  game: {
    status: Status;
    events: number;
    byType: Record<string, number>;
    lobbies: string[];
    roundsStarted: number;
    roundsEnded: number;
    lostEvents: number;
    impostorRestarts: number;
    repeatedMeetingEnds: number;
    notes: string[];
  };
  voice: {
    status: Status;
    utterances: number;
    speakers: { user: string; name: string; utterances: number; seconds: number }[];
    missingFiles: string[];
    /** Utterances whose audio the voice bot couldn't upload (`file` is null). */
    notUploaded: number;
    notes: string[];
  };
  emotibit: {
    status: Status;
    devices: { device: string; streams: StreamReport[]; missingExpected: string[] }[];
    notes: string[];
  };
  bands: {
    status: Status;
    bands: BandReport[];
    notes: string[];
  };
  /** The night's start and stop, from the voice bot. Absent for receiver files, which have none. */
  recording?: { id: string; started?: string; stopped?: string; stoppedBy?: "command" | "auto"; notes: string[] };
  clock: ClockReport;
  sync: {
    /** Each tap: its onset on the EmotiBit's own (uncorrected) clock, and the chat and utterance it matched. */
    markers: { at: string; device: string; peakG: number; chatAt?: string; voiceAt?: string }[];
    emotibitLagMs?: number;
    voiceLagMs?: number;
    emotibitVsVoiceMs?: number;
    note: string;
  };
  duplicateMessages: number;
  malformedLines: number;
  malformedExamples: { line: number; problem: string }[];
}

const DROPOUT_MS = 2000;
/** A status stands for at most this long, when the next one is late or never comes. */
const STATUS_SPAN_MS = 60_000;
/** A band stream below this share of its expected rate is reported. */
const SLOW_RATE = 0.8;

export function checkSession(session: Session, fileExists?: (file: string) => boolean): CheckReport {
  const openx = session.source === "openx";
  const game = checkGame(session);
  const voice = checkVoice(session, fileExists);
  const emotibit = checkEmotiBit(session);
  const bands = checkBands(session);
  const clock = checkClocks(session.clock, session.source);
  const sync = findSyncMarkers(session);
  const recording = openx ? checkRecording(session) : undefined;

  const hasEmotiBit = emotibit.devices.length > 0;
  const hasBands = bands.bands.length > 0;
  // Body readings are there if an EmotiBit or a band sent them; a night needs one of the two, not both.
  const body: Status = hasEmotiBit && hasBands
    ? (emotibit.status === "ok" && bands.status === "ok" ? "ok" : "warning")
    : hasEmotiBit ? emotibit.status : hasBands ? bands.status : "absent";
  const statuses = [game.status, voice.status, body, ...(clock.status === "warning" ? ["warning" as const] : [])];
  const overall = statuses.includes("absent") ? "problems" : statuses.includes("warning") ? "warnings" : "ok";
  const line = (name: string, s: Status, detail: string) => `${name}: ${s === "ok" ? "OK" : s === "warning" ? "warning" : "missing"}. ${detail}`;

  const summary: string[] = [];
  if (recording) summary.push(`Session: ${recording.notes[0]}`);
  summary.push(line("Game events", game.status, game.notes[0] ?? `${game.events} events.`));
  summary.push(line("Voice", voice.status, voice.notes[0] ?? `${voice.utterances} utterances.`));
  if (!openx || hasEmotiBit) summary.push(line("EmotiBit", emotibit.status, emotibit.notes[0] ?? `${emotibit.devices.length} device(s).`));
  if (openx || hasBands) summary.push(line("Bands", bands.status, bands.notes[0] ?? `${bands.bands.length} band(s).`));
  if (openx) summary.push(`Clock: ${clock.note}`);
  if (!openx || hasEmotiBit) summary.push(`Sync: ${sync.note}`);
  if (session.duplicates > 0) summary.push(`${session.duplicates} duplicate message(s) were dropped.`);
  if (session.issueCount > 0) summary.push(`${session.issueCount} line(s) could not be read.`);
  summary.push(...session.notes);

  const minutes = (session.lastMs - session.firstMs) / 60000;
  return {
    session: session.name,
    start: iso(session.firstMs),
    end: iso(session.lastMs),
    minutes: Number.isFinite(minutes) ? round(minutes, 1) : 0,
    overall,
    summary,
    game,
    voice,
    emotibit,
    bands,
    recording,
    clock,
    sync: syncReport(sync),
    duplicateMessages: session.duplicates,
    malformedLines: session.issueCount,
    malformedExamples: session.issues.slice(0, 5),
  };
}

function checkGame(session: Session): CheckReport["game"] {
  const events = session.game;
  const byType: Record<string, number> = {};
  for (const e of events) byType[e.type] = (byType[e.type] ?? 0) + 1;

  // seq counts up per Impostor process and starts over when Impostor restarts, so read it in arrival order.
  const byArrival = [...events].sort((a, b) => a.rx - b.rx);
  let lostEvents = 0, impostorRestarts = 0;
  for (let i = 1; i < byArrival.length; i++) {
    const gap = byArrival[i].seq - byArrival[i - 1].seq;
    if (gap > 1) lostEvents += gap - 1;
    if (gap <= 0) impostorRestarts++;
  }

  const lobbies = splitGames(events);
  const rounds = lobbies.flatMap((l) => l.rounds);
  const roundsEnded = rounds.filter((r) => r.endedAt !== undefined).length;
  const repeatedMeetingEnds = rounds.flatMap((r) => r.meetings).reduce((n, m) => n + m.extraEnds, 0);

  const notes: string[] = [];
  let status: Status = "ok";
  if (events.length === 0) {
    status = "absent";
    notes.push("No game events. Is the plugin loaded (\"GameNight Relay enabled\" in the Impostor log) and was a lobby created?");
  } else {
    notes.push(
      rounds.length === 0
        ? `${events.length} events from ${lobbies.length} lobby(ies), lobby only: no round started (a round needs 4 players).`
        : `${events.length} events, ${rounds.length} round(s) started and ${roundsEnded} finished.`,
    );
  }
  if (lostEvents > 0) {
    status = "warning";
    notes.push(
      session.source === "openx"
        ? `${lostEvents} game event(s) were lost on the way to OpenX (gaps in seq), after the plugin's retries.`
        : `${lostEvents} game event(s) were lost on the way to the receiver (gaps in seq); the plugin doesn't retry.`,
    );
  }
  if (impostorRestarts > 0) notes.push(`Impostor restarted ${impostorRestarts} time(s) during the session.`);
  if (rounds.length > roundsEnded) {
    notes.push(`${rounds.length - roundsEnded} round(s) have no end: the recording stopped mid-round, Impostor restarted, or game.ended was lost.`);
  }
  if (repeatedMeetingEnds > 0) {
    notes.push(`${repeatedMeetingEnds} meeting(s) ended more than once, which happens when Voting Time is ∞; the last result is used.`);
  }
  if (events.length > 0 && !byType["chat"]) notes.push("No chat events: only Free Chat is relayed, not Quick Chat.");

  return {
    status,
    events: events.length,
    byType,
    lobbies: lobbies.map((l) => l.code),
    roundsStarted: rounds.length,
    roundsEnded,
    lostEvents,
    impostorRestarts,
    repeatedMeetingEnds,
    notes,
  };
}

function checkVoice(session: Session, fileExists?: (file: string) => boolean): CheckReport["voice"] {
  const speakers = new Map<string, { user: string; name: string; utterances: number; seconds: number }>();
  for (const u of session.voice) {
    const s = speakers.get(u.user) ?? { user: u.user, name: u.name, utterances: 0, seconds: 0 };
    s.utterances++;
    s.seconds += (u.end - u.start) / 1000;
    s.name = u.name;
    speakers.set(u.user, s);
  }
  const files = session.voice.map((u) => u.file).filter((f): f is string => f !== null);
  const missingFiles = fileExists ? files.filter((f) => !fileExists(f)) : [];
  const notUploaded = session.voice.length - files.length;

  const notes: string[] = [];
  let status: Status = "ok";
  if (session.voice.length === 0) {
    status = "absent";
    notes.push("No utterances. Was /gamenight start run by a listed player, and did anyone speak?");
  } else {
    const list = [...speakers.values()].map((s) => `${s.name} (${s.utterances}, ${round(s.seconds, 1)} s)`).join(", ");
    notes.push(`${session.voice.length} utterance(s) from ${speakers.size} speaker(s): ${list}.`);
  }
  if (missingFiles.length > 0) {
    status = "warning";
    notes.push(`${missingFiles.length} utterance file(s) are missing from ${session.source === "openx" ? "the workspace's files" : "the data folder"}.`);
  }
  if (notUploaded > 0) {
    status = "warning";
    notes.push(`${notUploaded} utterance(s) have no audio: the voice bot couldn't upload them (no files key, or the upload failed).`);
  }
  return {
    status,
    utterances: session.voice.length,
    speakers: [...speakers.values()].map((s) => ({ ...s, seconds: round(s.seconds, 1) })),
    missingFiles: missingFiles.slice(0, 10),
    notUploaded,
    notes,
  };
}

function checkEmotiBit(session: Session): CheckReport["emotibit"] {
  const byDevice = new Map<string, Stream[]>();
  for (const s of session.streams) {
    if (!isBandDevice(s.device)) byDevice.set(s.device, [...(byDevice.get(s.device) ?? []), s]);
  }

  const notes: string[] = [];
  let status: Status = "ok";
  if (byDevice.size === 0) {
    status = "absent";
    notes.push(
      session.source === "openx"
        ? "No EmotiBit data, as expected: no EmotiBit sends to OpenX."
        : "No EmotiBit data. In the Oscilloscope, Output List → OSC has to be turned on after every launch.",
    );
  }

  const devices = [...byDevice.entries()].map(([device, streams]) => {
    const reports = streams.map(streamReport);
    const missingExpected = EXPECTED_STREAMS.filter((e) => !streams.some((s) => s.stream === e));
    const eda = reports.find((r) => r.stream === "EDA");
    const hr = streams.find((s) => s.stream === "HR");

    const problems: string[] = [];
    if (missingExpected.length > 0) problems.push(`missing ${missingExpected.join(", ")}`);
    if (eda && eda.messagesPerSecond < 5) problems.push(`EDA arriving at only ${eda.messagesPerSecond} messages/s (expected about 10)`);
    if (eda?.median !== undefined && eda.median < 0.15) {
      problems.push(`EDA sits near ${eda.median} µS, which usually means poor electrode contact or very dry skin`);
    }
    if (eda && eda.dropouts > 0) problems.push(`EDA dropped out ${eda.dropouts} time(s), longest ${eda.longestDropoutSeconds} s`);
    if (hr && hr.v.length > 5) {
      const implausible = hr.v.filter((b) => b < 35 || b > 200).length / hr.v.length;
      if (implausible > 0.1) problems.push(`${Math.round(implausible * 100)}% of heart-rate values are outside 35-200 bpm (check the PPG fit)`);
    }

    if (problems.length > 0) {
      status = "warning";
      notes.push(`${device}: ${problems.join("; ")}.`);
    } else {
      notes.push(`${device}: ${streams.length} streams; EDA at ${eda?.messagesPerSecond ?? 0} messages/s.`);
    }
    return { device, streams: reports, missingExpected };
  });

  return { status, devices, notes };
}

function checkBands(session: Session): CheckReport["bands"] {
  if (session.bands.length === 0) {
    return {
      status: "absent",
      bands: [],
      notes: [
        session.source === "openx"
          ? "No band data. Was a band switched on, on its cell and connected (two blinks every 3 s)?"
          : "No band data.",
      ],
    };
  }
  const notes: string[] = [];
  let status: Status = "ok";
  const bands = session.bands.map((record) => {
    const { report, problems, summary } = bandReport(session, record);
    if (problems.length > 0) {
      status = "warning";
      notes.push(`${record.band}: ${problems.join("; ")}.`);
    } else {
      notes.push(`${record.band}: ${summary}`);
    }
    return report;
  });
  return { status, bands, notes };
}

function bandReport(session: Session, record: BandRecord): { report: BandReport; problems: string[]; summary: string } {
  const streams = session.streams.filter((s) => s.device === record.device);
  const statuses = [...record.statuses].sort((a, b) => a.at - b.at);
  const usb = spans(statuses, record, (s) => s.usb === true, "usb_on", "usb_off");
  const expected = bandExpected(record.firmware);
  const reports = streams.map((s) => bandStreamReport(s, expected.hz[s.stream], s.stream.startsWith("EDA") ? usb : []));
  const names = new Set(streams.map((s) => s.stream));
  const missingExpected = expected.streams
    .filter((e) => !(Array.isArray(e) ? e : [e]).some((name) => names.has(name)))
    .map((e) => (Array.isArray(e) ? e.join(" or ") : e));
  const lost = record.boots.reduce((n, b) => n + b.lost, 0);
  const connects = record.boots.reduce((n, b) => n + b.connects, 0);
  const gapEvents = record.events.filter((e) => e.kind === "gap").length;
  const lowWarnings = record.events.filter((e) => e.kind === "low_battery").length;
  const bats = statuses.map((s) => s.bat).filter((b): b is number => b !== undefined);
  const contact: Record<string, number> = {};
  for (const s of statuses) if (s.contact) contact[s.contact] = (contact[s.contact] ?? 0) + 1;

  const reasons: string[] = [];
  const minutesOf = (ms: number) => Math.max(1, Math.round(ms / 60000));
  const onUsb = usb.reduce((n, [a, b]) => n + (b - a), 0);
  if (onUsb > 0) reasons.push(`on USB for about ${minutesOf(onUsb)} min: it charges then, and sends no skin conductance`);
  for (const state of ["open", "poor"]) {
    const ms = heldFor(statuses, (s) => s.contact === state && s.usb !== true);
    if (ms > 0) {
      reasons.push(
        state === "open"
          ? `contact open for about ${minutesOf(ms)} min: a lead unplugged or off the fingers`
          : `contact poor for about ${minutesOf(ms)} min: skin conductance near zero while worn`,
      );
    }
  }
  const settling = heldFor(statuses, (s) => s.settling === true);
  if (settling > 0) reasons.push(`settling for about ${minutesOf(settling)} min after going on the wrist`);
  if (gapEvents > 0) reasons.push(`${gapEvents} gap event(s): data the band discarded itself, with its time range`);

  const problems: string[] = [];
  const allOnUsb = streams.length === 0 && statuses.length > 0 && statuses.every((s) => s.usb === true);
  if (missingExpected.length > 0 && !allOnUsb) problems.push(`missing ${missingExpected.join(", ")}`);
  if (allOnUsb) reasons.push("on USB the whole time, when it sends only its status");
  if (lost > 0) problems.push(`${lost} message(s) never arrived (gaps in seq)`);
  const expectedNames = expected.streams.flat();
  const dropped = reports.filter((r) => r.dropouts > 0 && expectedNames.includes(r.stream));
  for (const r of dropped) problems.push(`${r.stream} dropped out ${r.dropouts} time(s), longest ${r.longestDropoutSeconds} s`);
  // A sensor that delivers far fewer samples than its rate, while it isn't dropping out, is losing them.
  const slow = reports.filter((r) =>
    expectedNames.includes(r.stream) && r.dropouts === 0 && r.expectedHz !== undefined && r.samplesPerSecond > 0 &&
    r.samplesPerSecond < SLOW_RATE * r.expectedHz && bandStreamInfo(r.stream).kind === "periodic"
  );
  for (const r of slow) problems.push(`${r.stream} at ${r.samplesPerSecond} samples/s, where about ${r.expectedHz} are expected`);
  if (lowWarnings > 0) problems.push(`battery low (${lowWarnings} warning(s)${bats.length ? `, lowest ${Math.min(...bats)}%` : ""})`);
  if (record.unplacedSamples > 0) problems.push(`${record.unplacedSamples} sample(s) sent before a clock sync that never came, left out`);

  const eda = reports.find((r) => r.stream === "EDA" || r.stream === "EDA:LEAD");
  const summary = `${streams.length} streams${eda ? `; ${eda.stream} at ${eda.samplesPerSecond} samples/s` : ""}` +
    `${bats.length ? `; battery ${bats[0]}% to ${bats[bats.length - 1]}%` : ""}` +
    `${connects > 1 ? `; connected ${connects} times (a token renewal reconnects)` : ""}` +
    `${reasons.length ? `. Not faults: ${reasons.join("; ")}` : ""}.`;

  return {
    report: {
      band: record.band,
      device: record.device,
      firmware: record.firmware,
      boots: record.boots.length,
      messages: record.messages,
      duplicates: record.duplicates,
      lost,
      gapEvents,
      connects,
      streams: reports,
      missingExpected,
      battery: bats.length ? { first: bats[0], last: bats[bats.length - 1], lowest: Math.min(...bats), lowWarnings } : undefined,
      contact: Object.keys(contact).length ? contact : undefined,
      reasons,
      untimedSamples: record.untimedSamples,
      unplacedSamples: record.unplacedSamples,
    },
    problems,
    summary,
  };
}

function checkRecording(session: Session): NonNullable<CheckReport["recording"]> {
  const b = session.session;
  if (!b) {
    return { id: session.name, notes: ["no session.started or session.stopped arrived in this window."] };
  }
  const notes: string[] = [];
  const started = b.startedAt !== undefined ? iso(b.startedAt) : undefined;
  const stopped = b.stoppedAt !== undefined ? iso(b.stoppedAt) : undefined;
  if (started && stopped) {
    const how = b.stoppedBy === "auto" ? "by the voice bot on its own (no players left, moved, a lost connection, or shutting down)" : "with /gamenight stop";
    notes.push(`${b.id}, ${round((b.stoppedAt! - b.startedAt!) / 60000, 1)} min, stopped ${how}.`);
  } else if (started) {
    notes.push(`${b.id}, started and not stopped: still recording, or its stop never arrived.`);
  } else {
    notes.push(`${b.id}: its session.started never arrived, so the start is taken from its ID.`);
  }
  return { id: b.id, started, stopped, stoppedBy: b.stoppedBy, notes };
}

/** Time a condition held across statuses: each status stands until the next, for at most a minute. */
function heldFor(statuses: BandStatus[], held: (s: BandStatus) => boolean): number {
  let ms = 0;
  for (let i = 0; i < statuses.length; i++) {
    if (!held(statuses[i])) continue;
    const next = statuses[i + 1]?.at ?? statuses[i].at + STATUS_SPAN_MS;
    ms += Math.min(next - statuses[i].at, STATUS_SPAN_MS);
  }
  return ms;
}

/** Stretches when a condition held, from statuses and the events that mark its edges. */
function spans(
  statuses: BandStatus[],
  record: BandRecord,
  held: (s: BandStatus) => boolean,
  onKind: string,
  offKind: string,
): [number, number][] {
  const points = [
    ...statuses.map((s) => ({ at: s.at, on: held(s) })),
    ...record.events.filter((e) => e.kind === onKind || e.kind === offKind).map((e) => ({ at: e.at, on: e.kind === onKind })),
  ].sort((a, b) => a.at - b.at);
  const out: [number, number][] = [];
  let from: number | undefined;
  for (const p of points) {
    if (p.on && from === undefined) from = p.at;
    if (!p.on && from !== undefined) {
      out.push([from, p.at]);
      from = undefined;
    }
  }
  if (from !== undefined) out.push([from, Math.max(from, points[points.length - 1].at + STATUS_SPAN_MS)]);
  return out;
}

function streamReport(s: Stream): StreamReport {
  const info = streamInfo(s.stream);
  const seconds = (s.messages.at(-1)! - s.messages[0]) / 1000;
  let dropouts = 0, longest = 0;
  if (info.kind === "periodic") {
    for (let i = 1; i < s.messages.length; i++) {
      const gap = s.messages[i] - s.messages[i - 1];
      if (gap > DROPOUT_MS) {
        dropouts++;
        longest = Math.max(longest, gap);
      }
    }
  }
  const med = median(s.v);
  return {
    stream: s.stream,
    label: info.label,
    unit: info.unit,
    messages: s.messages.length,
    messagesPerSecond: seconds > 0 ? round((s.messages.length - 1) / seconds, 1) : 0,
    samplesPerSecond: seconds > 0 ? round(s.v.length / seconds, 1) : 0,
    expectedHz: info.hz,
    dropouts,
    longestDropoutSeconds: round(longest / 1000, 1),
    median: med === undefined ? undefined : round(med, 3),
  };
}

/**
 * A band stream: rates from its own sample times, since a band stamps every sample. A dropout is a gap in the
 * samples, unless it falls while the band was charging (`excused`), when skin conductance is off by design.
 */
function bandStreamReport(s: Stream, expectedHz: number | undefined, excused: [number, number][]): StreamReport {
  const info = bandStreamInfo(s.stream);
  const seconds = s.t.length > 1 ? (s.t[s.t.length - 1] - s.t[0]) / 1000 : 0;
  let first = Infinity, last = -Infinity;
  for (const m of s.messages) {
    if (m < first) first = m;
    if (m > last) last = m;
  }
  const arrivalSeconds = (last - first) / 1000;
  let dropouts = 0, longest = 0;
  if (info.kind === "periodic") {
    for (let i = 1; i < s.t.length; i++) {
      const gap = s.t[i] - s.t[i - 1];
      if (gap <= DROPOUT_MS) continue;
      if (excused.some(([a, b]) => s.t[i - 1] >= a - DROPOUT_MS && s.t[i] <= b + DROPOUT_MS)) continue;
      dropouts++;
      longest = Math.max(longest, gap);
    }
  }
  const med = median(s.v);
  return {
    stream: s.stream,
    label: info.label,
    unit: info.unit,
    messages: s.messages.length,
    messagesPerSecond: arrivalSeconds > 0 ? round((s.messages.length - 1) / arrivalSeconds, 1) : 0,
    samplesPerSecond: seconds > 0 ? round((s.t.length - 1) / seconds, 1) : 0,
    expectedHz: expectedHz ?? info.hz,
    dropouts,
    longestDropoutSeconds: round(longest / 1000, 1),
    median: med === undefined ? undefined : round(med, 3),
  };
}

/** Sync results for a reader: times as ISO stamps, delays in whole milliseconds. */
function syncReport(sync: SyncResult): CheckReport["sync"] {
  const ms = (x?: number) => (x === undefined ? undefined : Math.round(x));
  return {
    markers: sync.markers.map((m) => ({
      at: iso(m.at),
      device: m.device,
      peakG: round(m.peakG, 2),
      chatAt: m.chatAt === undefined ? undefined : iso(m.chatAt),
      voiceAt: m.voiceAt === undefined ? undefined : iso(m.voiceAt),
    })),
    emotibitLagMs: ms(sync.emotibitLagMs),
    voiceLagMs: ms(sync.voiceLagMs),
    emotibitVsVoiceMs: ms(sync.emotibitVsVoiceMs),
    note: sync.note,
  };
}

function iso(ms: number) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

function round(x: number, digits: number) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
