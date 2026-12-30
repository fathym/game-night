/**
 * Reading a night from OpenX, against a fake API that serves fixtures/openx-response.json: one `window` answer in
 * OpenX's shape, for a made-up two-minute session (no real row, and no player's data).
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { initWorkbenchTelemetry, Workbench, WorkbenchRunner } from "@fathym/fai/workbenches";
import { GameNightTool } from "../src/GameNightTool.ts";
import { checkSession } from "../src/session/check.ts";
import { parseSession, type Session } from "../src/session/parse.ts";
import { decodeRows } from "../src/session/rows.ts";
import { OpenXSource } from "../src/store/OpenXSource.ts";
import { sourceConfig } from "../src/sourceConfig.ts";

initWorkbenchTelemetry(); // keeps fAI's debug logging out of the test output

const FIXTURE = JSON.parse(await Deno.readTextFile(new URL("../fixtures/openx-response.json", import.meta.url)));
const RESULT = FIXTURE.Outputs.result;
const ROWS = RESULT.Rows as [string, Record<string, unknown>][];
const API = "https://openx.example/ox-api";
const TOKEN = "a-test-key-that-must-never-be-repeated";
const SESSION = "2026-10-05T20:00:00.000Z";
const NOW = Date.UTC(2026, 9, 6); // the next day: the session is settled

interface FakeOptions {
  /** A window answer with more rows than this comes back cut short. */
  truncateOver?: number;
  /** Answer every warm query with this instead. */
  refuse?: () => Response;
  sessionsRows?: unknown[];
  files?: string[];
  filesStatus?: number;
}

function fakeOpenX(options: FakeOptions = {}) {
  const calls: URL[] = [];
  const answer = (rows: unknown[], page = RESULT.Page) =>
    Response.json({ Engine: "steps", Outputs: { result: { ...RESULT, Rows: rows, Page: page } } });
  const fakeFetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    assertEquals((init?.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
    if (url.pathname.includes("/warm-queries/") && options.refuse) return Promise.resolve(options.refuse());
    if (url.pathname.endsWith("/warm-queries/sessions")) {
      return Promise.resolve(answer(options.sessionsRows ?? ROWS.filter(([, b]) => b.src === "session").reverse()));
    }
    if (url.pathname.endsWith("/warm-queries/window")) {
      const from = Date.parse(url.searchParams.get("window_start")!), to = Date.parse(url.searchParams.get("window_end")!);
      const inside = ROWS.filter(([t]) => Date.parse(t) >= from && Date.parse(t) < to);
      if (options.truncateOver !== undefined && inside.length > options.truncateOver) {
        return Promise.resolve(answer(inside.slice(0, options.truncateOver), { Truncated: true, Reason: "too many records" }));
      }
      return Promise.resolve(answer(inside));
    }
    if (url.pathname.endsWith("/files")) {
      if (options.filesStatus) return Promise.resolve(new Response("{}", { status: options.filesStatus }));
      const all = (options.files ?? []).filter((f) => f.startsWith(url.searchParams.get("prefix")!));
      const start = Number(url.searchParams.get("cursor") ?? 0), size = 1; // one a page, so paging is exercised
      const page = all.slice(start, start + size).map((Name) => ({ Name, Size: 10 }));
      const more = start + size < all.length;
      return Promise.resolve(Response.json({ Files: page, Cursor: more ? String(start + size) : undefined, HasMore: more }));
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  }) as typeof globalThis.fetch;
  return { fetch: fakeFetch, calls };
}

const source = (options: FakeOptions = {}, sliceMs = 30_000) =>
  new OpenXSource({ api: API, token: TOKEN, fetch: fakeOpenX(options).fetch, now: () => NOW, sleep: () => Promise.resolve(), sliceMs });

const uploaded = ROWS.map(([, b]) => b).filter((b) => b.src === "voice" && b.file).map((b) => b.file as string);

/** The same rows as a receiver file, each stamped with its arrival as `rx`. */
const asJsonl = () => parseSession(ROWS.map(([t, b]) => JSON.stringify({ ...b, rx: t })).join("\n") + "\n", SESSION);

/** The parts of a session that don't depend on where it was read from. */
const content = (s: Session) => ({ game: s.game, voice: s.voice, streams: s.streams, bands: s.bands, session: s.session, issues: s.issues });

Deno.test("openx: lists the session from its start and stop", async () => {
  const listed = await source().list();
  assertEquals(listed, [{ name: SESSION, start: SESSION, end: "2026-10-05T20:01:30.000Z", minutes: 1.5, open: undefined }]);
});

Deno.test("openx: a session read in slices is the same night a receiver file with the same messages gives", async () => {
  const fake = fakeOpenX({ files: uploaded });
  const s = await new OpenXSource({ api: API, token: TOKEN, fetch: fake.fetch, now: () => NOW, sliceMs: 30_000 }).load();
  const windows = fake.calls.filter((u) => u.pathname.endsWith("/window"));
  // From two minutes before the start's arrival to two minutes after the stop's: 330 s, 30 s at a time.
  assertEquals(windows.length, 12);
  assertEquals(windows[0].searchParams.get("window_start"), "2026-10-05T19:58:00.040Z");
  assertEquals(windows.at(-1)!.searchParams.get("window_end"), "2026-10-05T20:03:30.050Z");
  assertEquals(s.source, "openx");
  assertEquals(s.lines, ROWS.length);
  assertEquals(content(s), content(asJsonl()));
  assertEquals(s.session, { id: SESSION, startedAt: Date.parse(SESSION), stoppedAt: Date.parse("2026-10-05T20:01:30.000Z"), stoppedBy: "command" });
  assert(s.clock.some((c) => c.sender === "band:B01") && s.clock.some((c) => c.sender === "game"));
  assertEquals(asJsonl().clock, [], "a receiver file has no common arrival clock");
});

Deno.test("openx: a slice the engine cuts short is read again in halves", async () => {
  // At the reader's own 15-minute slices, the whole session comes in one answer, which is cut at 80 rows here.
  const fake = fakeOpenX({ truncateOver: 80 });
  const s = await new OpenXSource({ api: API, token: TOKEN, fetch: fake.fetch, now: () => NOW }).load(SESSION);
  assertEquals(content(s), content(asJsonl()));
  assert(fake.calls.filter((u) => u.pathname.endsWith("/window")).length > 2, "the slice was split");
  // A minute that is still cut short can't be split further, and says so rather than reading part of it.
  await assertRejects(() => source({ truncateOver: 0 }, 15 * 60_000).load(), Error, "cut a single minute");
});

Deno.test("openx: the check reads the night, its audio a page at a time, and every sender's clock", async () => {
  const files = uploaded.slice(1); // the first upload is missing from the files
  const src = source({ files });
  const s = await src.load();
  const report = checkSession(s, src.fileCheck(s));
  assertEquals(report.voice.missingFiles, [uploaded[0]]);
  assertEquals(report.voice.notUploaded, 1);
  assertEquals(report.game.lobbies, ["FIXTUR"]);
  assertEquals(report.bands.bands.map((b) => [b.band, b.firmware, b.missingExpected]), [["B01", "telemetrytest", []]]);
  assertEquals(report.clock.status, "ok", report.clock.note);
  assertEquals(report.clock.senders.map((c) => c.sender), ["game", "voice bot", "band:B01"]);
  assertEquals(report.recording?.stoppedBy, "command");
  assertStringIncludes(report.summary[0], "Session: 2026-10-05T20:00:00.000Z, 1.5 min, stopped with /gamenight stop.");
  assert(!report.summary.some((l) => l.startsWith("EmotiBit")), "no EmotiBit line for a night on OpenX");
});

Deno.test("openx: without Workspace.Files.Read, audio isn't checked, and the report says so", async () => {
  const src = source({ filesStatus: 403 });
  const s = await src.load();
  assertEquals(src.fileCheck(s), undefined);
  const report = checkSession(s, src.fileCheck(s));
  assertEquals(report.voice.missingFiles, []);
  assertStringIncludes(report.summary.join("\n"), "Audio files weren't checked: the key lacks Workspace.Files.Read.");
});

Deno.test("openx: each refusal says what to do, and none repeats the key", async () => {
  const cases: [() => Response, string][] = [
    [() => Response.json({ Message: "This request could not be authorized." }, { status: 401 }), "mint a new one"],
    [() => Response.json({ Code: "OXAPI_REQUIRED_RIGHTS_MISSING", MissingRights: ["Workspace.WarmQuery.Run"] }, { status: 403 }), "it lacks Workspace.WarmQuery.Run"],
    [() => Response.json({ HasError: true, Messages: { Error: "Warm query was not found." } }, { status: 404 }), "Step 6"],
    [() => Response.json({ Code: "WARM_QUERY_NOT_DEPLOYED", Reason: "Saved, never deployed.", Remedy: "Deploy to publish it." }, { status: 409 }), "Deploy the workspace"],
    [() => Response.json({ Engine: "steps", Outputs: { result: { Status: "Failed", Code: "ENGINE_UNAVAILABLE", Message: "The engine is unavailable." } } }), "Start it in Cloud → Data → Data Fabric"],
    [() => new Response("busy", { status: 503 }), "OpenX answered 503"],
  ];
  for (const [refuse, says] of cases) {
    const err = await assertRejects(() => source({ refuse }).list());
    assertStringIncludes((err as Error).message, says);
    assert(!(err as Error).message.includes(TOKEN), "the key never appears in a message");
  }
  const offline = new OpenXSource({ api: API, token: TOKEN, fetch: () => Promise.reject(new TypeError("connection refused")), sleep: () => Promise.resolve() });
  const err = await assertRejects(() => offline.list(), Error, "Couldn't reach OpenX");
  assert(!err.message.includes(TOKEN));
});

Deno.test("openx: an empty workspace says so", async () => {
  await assertRejects(() => source({ sessionsRows: [] }).load(), Error, "No sessions in the game-night workspace yet");
});

Deno.test("openx: the hub's own fields never reach the model, and a RawData sent as text is read", () => {
  const rows = decodeRows(RESULT.Columns, [
    ["2026-10-05T20:00:01.000Z", { src: "game", "iothub-connection-device-id": "a-device-id", "iothub-enqueuedtime": "x" }],
    { EnqueuedTime: "2026-10-05T20:00:02.000Z", RawData: JSON.stringify({ src: "voice" }) },
    ["not a time", {}],
    ["2026-10-05T20:00:03.000Z", "not json"],
  ]);
  assertEquals(rows[0], { arrival: Date.parse("2026-10-05T20:00:01.000Z"), body: { src: "game" } });
  assertEquals(rows[1], { arrival: Date.parse("2026-10-05T20:00:02.000Z"), body: { src: "voice" } });
  assert("problem" in rows[2] && "problem" in rows[3]);
});

Deno.test("openx: the workbench reads OpenX only when both settings are set, and says so when one is missing", () => {
  const env = (vars: Record<string, string>) => (name: string) => vars[name];
  assertEquals(sourceConfig(env({ FATHYM_OX_SERVICE_JWT: TOKEN, GAMENIGHT_OX_API: API }), "f").OpenX, { Api: API, Token: TOKEN });
  const half = sourceConfig(env({ FATHYM_OX_SERVICE_JWT: TOKEN }), "f");
  assertEquals([half.OpenX, half.Demo], [undefined, true]);
  assertStringIncludes(half.Note!, "GAMENIGHT_OX_API isn't");
  assertEquals(sourceConfig(env({ GAMENIGHT_DATA: "/data" }), "f"), { OpenX: undefined, DataDir: "/data", Demo: false, Note: undefined });
});

Deno.test("openx: the tool's three operations answer from OpenX", async () => {
  const fake = fakeOpenX({ files: uploaded });
  const workbench = Workbench("test", "test").Tools({
    GameNight: GameNightTool({ DataDir: "unused", OpenX: { Api: API, Token: TOKEN, Fetch: fake.fetch } }),
  });
  const bench = await WorkbenchRunner(workbench).Open();
  try {
    const night = bench.Tools.GameNight;
    assertEquals((await night.Sessions({})).sessions.map((s) => s.name), [SESSION]);
    const report = await night.Check({ Session: SESSION });
    assertEquals(report.voice.notUploaded, 1);
    assertEquals(report.bands.bands.length, 1);
    const timeline = await night.Timeline({ Kinds: ["voice", "lobby"] });
    assertEquals(timeline.device, "band:B01");
    assert(timeline.entries.every((e) => e.eda !== undefined), "each entry carries the band's EDA");
    assertStringIncludes(timeline.entries.map((e) => e.text).join("\n"), "(no audio)");
  } finally {
    await bench.Close();
  }
});
