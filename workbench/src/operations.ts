/**
 * The workbench's analysis steps, as steward Operations on the GameNight tool's own steward. Each one
 * validates its input itself (fAI hands in-process and API-mode calls over unvalidated), takes the session
 * from the tool's shared source (the receiver's files, or the game-night OpenX workspace) and runs the pure
 * analysis in session/.
 */
import { z } from "zod";
import { Operation } from "@fathym/steward/operations";
import { type CheckReport, checkSession } from "./session/check.ts";
import { buildTimeline, ENTRY_KINDS, type TimelineResult } from "./session/timeline.ts";
import type { SessionListing, SessionSource } from "./store/SessionSource.ts";

/** IoC name of the tool's one session source, which keeps parsed sessions between calls. */
export const STORE = "GameNightSessionStore";

const DEMO_NOTE = "This is the synthetic demo session bundled with the workbench, not a recording. " +
  "Set FATHYM_OX_SERVICE_JWT and GAMENIGHT_OX_API to read the game-night OpenX workspace, or GAMENIGHT_DATA to read " +
  "the receiver's files.";

/** What every result from this source should say: the demo note, and any setting that is only half there. */
function notes(store: SessionSource): string[] {
  return [...(store.demo ? [DEMO_NOTE] : []), ...(store.note ? [store.note] : [])];
}

const Session = z.string().optional().describe("Session name, as listed by gamenight-sessions. The newest when omitted.");
/** With Z or an explicit offset: a bare time would be read in whatever time zone the server runs in. */
const Time = z.iso.datetime({ offset: true });

export const SessionsArgs = z.object({
  Limit: z.number().int().min(1).max(100).optional().describe("How many sessions to list, newest first (default 20)."),
});

export const CheckArgs = z.object({ Session });

export const TimelineArgs = z.object({
  Session,
  Lobby: z.string().optional().describe("Only this lobby, by its game code (gamenight-check lists them)."),
  Round: z.number().int().min(1).optional().describe(
    "Only this round of the lobby, counting from 1. Give Lobby too when the session has more than one.",
  ),
  From: Time.optional().describe("Only entries at or after this time, e.g. 2026-10-05T20:02:00Z."),
  To: Time.optional().describe("Only entries at or before this time, e.g. 2026-10-05T20:05:00Z."),
  Kinds: z.array(z.enum(ENTRY_KINDS)).optional().describe("Only these kinds of entry."),
  Device: z.string().optional().describe(
    "EmotiBit or band whose readings annotate the entries, e.g. /EmotiBit/0 or band:B01. The first one with EDA by default.",
  ),
  EmotibitLagMs: z.number().optional().describe("EmotiBit delay to correct for, in ms. Measured from sync taps by default. A band needs none."),
  Biometrics: z.boolean().optional().describe("Annotate entries with EDA and heart rate (default true)."),
  Limit: z.number().int().min(1).max(1000).optional().describe("Most entries to return (default 200)."),
});

export interface SessionsResult {
  total: number;
  sessions: SessionListing[];
  note?: string;
}

export const SessionsOp = Operation("sessions", "List recorded sessions, newest first")
  .Input(SessionsArgs)
  .Output(z.custom<SessionsResult>())
  .Services(async (_ctx, ioc) => ({ Store: await ioc.Resolve<SessionSource>(ioc.Symbol(STORE)) }))
  .Execute(async (ctx) => {
    const { Limit } = SessionsArgs.parse(ctx.Input ?? {});
    const store = ctx.Services!.Store;
    const sessions = await store.list();
    const note = notes(store).join(" ") || undefined;
    return { total: sessions.length, sessions: sessions.slice(0, Limit ?? 20), note };
  });

export const CheckOp = Operation("check", "Which streams a session captured, at what rates, with what gaps, offsets and clocks")
  .Input(CheckArgs)
  .Output(z.custom<CheckReport>())
  .Services(async (_ctx, ioc) => ({ Store: await ioc.Resolve<SessionSource>(ioc.Symbol(STORE)) }))
  .Execute(async (ctx) => {
    const { Session } = CheckArgs.parse(ctx.Input ?? {});
    const store = ctx.Services!.Store;
    const session = await store.load(Session);
    // The demo ships no audio, so its source has no utterance files to look for.
    const report = checkSession(session, store.fileCheck(session));
    report.summary.unshift(...notes(store));
    return report;
  });

export const TimelineOp = Operation("timeline", "Game moments, speech and the wearer's biometrics on one clock")
  .Input(TimelineArgs)
  .Output(z.custom<TimelineResult>())
  .Services(async (_ctx, ioc) => ({ Store: await ioc.Resolve<SessionSource>(ioc.Symbol(STORE)) }))
  .Execute(async (ctx) => {
    const args = TimelineArgs.parse(ctx.Input ?? {});
    const store = ctx.Services!.Store;
    const timeline = buildTimeline(await store.load(args.Session), {
      lobby: args.Lobby,
      round: args.Round,
      from: args.From,
      to: args.To,
      kinds: args.Kinds,
      device: args.Device,
      emotibitLagMs: args.EmotibitLagMs,
      biometrics: args.Biometrics,
      limit: args.Limit,
    });
    const note = notes(store).join(" ");
    return note ? { ...timeline, note } : timeline;
  });

export const GameNightOps = { Sessions: SessionsOp, Check: CheckOp, Timeline: TimelineOp };
