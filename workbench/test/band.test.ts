import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type Session, SessionBuilder } from "../src/session/parse.ts";
import { checkSession } from "../src/session/check.ts";
import { buildTimeline } from "../src/session/timeline.ts";
import { LEAD_OUT_S, OUTAGE_S, syntheticBandNight, T0 } from "./synthetic.ts";

const night = syntheticBandNight();

function read(rows = night.rows): Session {
  const builder = new SessionBuilder("bands", "openx");
  rows.forEach((r, i) => builder.add(r.body, r.arrival, i + 1));
  return builder.finish();
}

const session = read();
const stream = (band: string, name: string) => session.streams.find((s) => s.device === `band:${band}` && s.stream === name)!;

Deno.test("band: every sample lands within 1 ms of when it was taken, untimed and backlog ones included", () => {
  assertEquals(session.issueCount, 0, JSON.stringify(session.issues));
  for (const truth of night.truth) {
    const s = stream(truth.band, truth.stream);
    assert(s, `no ${truth.band} ${truth.stream}`);
    assertEquals(s.t.length, truth.t.length, `${truth.band} ${truth.stream} sample count`);
    for (let i = 0; i < truth.t.length; i++) {
      const off = Math.abs(s.t[i] - truth.t[i]);
      assert(off < 1, `${truth.band} ${truth.stream} sample ${i} is ${off.toFixed(3)} ms out`);
      assertEquals(s.v[i], truth.v[i]);
    }
  }
});

Deno.test("band: duplicates are dropped by (band, boot, seq), and the lost message is found", () => {
  assertEquals(session.duplicates, night.duplicates);
  const b01 = session.bands.find((b) => b.band === "B01")!;
  const b02 = session.bands.find((b) => b.band === "B02")!;
  assertEquals(b01.boots.reduce((n, b) => n + b.lost, 0), night.lost.B01);
  assertEquals(b02.boots.reduce((n, b) => n + b.lost, 0), night.lost.B02);
  assertEquals([b01.duplicates, b02.duplicates], [2, 1]);
  assertEquals([b01.firmware, b02.firmware], ["telemetrytest", "1.2.0"]);
  assert(b01.untimedSamples > 0 && b02.untimedSamples > 0, "both bands sent readings before their first sync");
  assertEquals([b01.unplacedSamples, b02.unplacedSamples], [0, 0]);
});

Deno.test("band: the outage's backlog lands where it was taken, not where it arrived", () => {
  const eda = stream("B02", "EDA");
  const during = eda.t.filter((t) => t >= T0 + OUTAGE_S[0] * 1000 && t < T0 + OUTAGE_S[1] * 1000).length;
  assertEquals(during, (OUTAGE_S[1] - OUTAGE_S[0]) * 20);
});

Deno.test("band: the check names each firmware's streams, and reports contact, settling and charging as reasons", () => {
  const report = checkSession(session);
  const [b01, b02] = report.bands.bands;
  assertEquals(b01.missingExpected, []);
  assertEquals(b02.missingExpected, []);
  assertEquals([b01.lost, b02.lost], [1, 0]);
  assertEquals(b02.gapEvents, 1);
  assertEquals([b01.connects, b02.connects], [1, 2]);
  const reasons = (b: typeof b01) => b.reasons.join("\n");
  assertStringIncludes(reasons(b01), "contact open");
  assertStringIncludes(reasons(b02), "contact poor");
  assertStringIncludes(reasons(b02), "settling");
  assertStringIncludes(reasons(b02), "on USB");
  assert(b02.streams.every((s) => s.dropouts === 0), "the backlog leaves no gap, and charging excuses the end");
  assertEquals(report.bands.status, "warning"); // B01's lost message
  assertStringIncludes(report.bands.notes.join("\n"), "1 message(s) never arrived");
  assertEquals(report.emotibit.status, "absent");
  assertEquals(report.overall === "problems", true, "no game or voice in this night");
});

Deno.test("band: the test sketch isn't expected to send heart rate, but the firmware is", () => {
  const noHr = night.rows.filter((r) => !(r.body.band === "B02" && r.body.type === "data"));
  const report = checkSession(read(noHr));
  const b02 = report.bands.bands.find((b) => b.band === "B02")!;
  assertEquals(b02.missingExpected, ["EDA or EDA:LEAD", "HR", "ACC:ACT", "THERM", "SCR:FREQ"]);
  assertEquals(report.bands.bands.find((b) => b.band === "B01")!.missingExpected, []);
});

Deno.test("band: a sensor delivering far fewer samples than its rate is reported", () => {
  // B01's pulse sensor gives only half of each second's readings, as a sensor dropping samples would.
  const halved = night.rows.map((r) => {
    if (r.body.band !== "B01" || r.body.type !== "data") return r;
    const d = (r.body.d as { s: string; v: unknown[] }[]).map((x) => (x.s === "PPG:GRN" ? { ...x, v: x.v.slice(0, 50) } : x));
    return { ...r, body: { ...r.body, d } };
  });
  const notes = checkSession(read(halved)).bands.notes.join("\n");
  assertStringIncludes(notes, "PPG:GRN at 50");
  assert(!checkSession(session).bands.notes.join("\n").includes("samples/s, where"), "the full night is at its rates");
});

Deno.test("band: the timeline reads a band's EDA with no lag correction, and taps are never searched on a band", () => {
  const event = (s: number, seq: number, type: string) => ({
    arrival: T0 + s * 1000 + 10,
    body: { src: "game", ts: new Date(T0 + s * 1000).toISOString(), seq, game: "BANDS1", type, data: { host: "Ada", player: { client: 1, name: "Ada" } } },
  });
  const outS = (LEAD_OUT_S[0] + LEAD_OUT_S[1]) / 2;
  const s = read([...night.rows, event(50, 1, "game.created"), event(outS, 2, "lobby.joined")].sort((a, b) => a.arrival - b.arrival));
  const t = buildTimeline(s, { device: "band:B01" });
  assertEquals(t.lagSource, "none");
  assertEquals(t.emotibitLagMs, 0);
  assert(t.entries[0].eda && t.entries[0].eda.now > 1.8, `EDA at the lobby: ${t.entries[0].eda?.now}`);
  assertEquals(t.entries[1].eda?.now, 0.01, "the lead was out");
  assertEquals(buildTimeline(s).device, "band:B01", "the first device with EDA, lead or wrist");
});
