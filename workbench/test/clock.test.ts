import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { checkClocks, CLOCK_BOUND_MS } from "../src/session/clock.ts";
import { type ClockSample, SessionBuilder } from "../src/session/parse.ts";
import { syntheticBandNight, T0 } from "./synthetic.ts";

/**
 * A sender's stamps for `minutes` minutes, 60 a minute. Within each minute arrival − stamp runs from `base(m)` up by
 * half a millisecond a message, so the minute's 5th percentile is exactly base(m) + 1 ms.
 */
function sender(name: string, minutes: number, base: (m: number) => number, backlog = false): ClockSample[] {
  const out: ClockSample[] = [];
  for (let m = 0; m < minutes; m++) {
    for (let k = 0; k < 60; k++) {
      const arrival = T0 + m * 60_000 + k * 1000;
      out.push({ sender: name, arrival, stamp: arrival - (base(m) + ((k * 7) % 60) * 0.5) });
    }
  }
  if (backlog) {
    // A backlog drained in minute 12: stamps a minute old, which must never move that minute's percentile.
    for (let k = 0; k < 120; k++) out.push({ sender: name, arrival: T0 + 12 * 60_000 + k * 50, stamp: T0 + 11 * 60_000 - 60_000 + k * 500, backlog: true });
  }
  return out.sort((a, b) => a.arrival - b.arrival);
}

Deno.test("clock: a sender drifting 2 ms a minute is flagged from the minute it leaves the bound", () => {
  const report = checkClocks(sender("band:B01", 40, (m) => 100 + 2 * m), "openx");
  const s = report.senders[0];
  // 5th percentile = 101 + 2m, past +150 ms from minute 25.
  assertEquals(s.flagged[0].minute, new Date(T0 + 25 * 60_000).toISOString());
  assertEquals(s.flagged[0].problem, "drift");
  assertEquals(s.flaggedMinutes, 15);
  assertEquals(report.status, "warning");
  assertStringIncludes(report.note, "band:B01: 15 minute(s) flagged");
});

Deno.test("clock: a 500 ms step is flagged as a jump", () => {
  const s = checkClocks(sender("game", 20, (m) => (m < 10 ? 60 : 560)), "openx").senders[0];
  assertEquals(s.flagged[0].minute, new Date(T0 + 10 * 60_000).toISOString());
  assertEquals(s.flagged[0].problem, "drift and jump");
  assert(s.flagged.slice(1).every((m) => m.problem === "drift"), "only the step itself is a jump");
});

Deno.test("clock: a clean sender is never flagged, and a backlog never moves its percentile", () => {
  const report = checkClocks([...sender("voice bot", 30, () => 40), ...sender("band:B02", 30, () => 70, true)], "openx");
  assertEquals(report.status, "ok");
  for (const s of report.senders) assertEquals(s.flaggedMinutes, 0, s.sender);
  const band = report.senders.find((s) => s.sender === "band:B02")!;
  assertEquals(band.backlogSkipped, 120);
  assertEquals(band.p5Ms, { lowest: 71, median: 71, highest: 71 });
  assertEquals(report.senders.map((s) => s.sender), ["voice bot", "band:B02"]);
  assertStringIncludes(report.note, `${CLOCK_BOUND_MS.low} to +${CLOCK_BOUND_MS.high} ms`);
});

Deno.test("clock: a band night's own stamps pass, with its outage's backlog left out", () => {
  const builder = new SessionBuilder("bands", "openx");
  syntheticBandNight().rows.forEach((r, i) => builder.add(r.body, r.arrival, i + 1));
  const report = checkClocks(builder.finish().clock, "openx");
  assertEquals(report.status, "ok", report.note);
  const b02 = report.senders.find((s) => s.sender === "band:B02")!;
  assert(b02.backlogSkipped >= 100, `backlog skipped: ${b02.backlogSkipped}`);
});

Deno.test("clock: a receiver file isn't checked, because it has no common arrival clock", () => {
  const report = checkClocks([], "jsonl");
  assertEquals(report.status, "not checked");
  assertEquals(report.senders, []);
});
