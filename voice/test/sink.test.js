import { test } from "node:test";
import assert from "node:assert/strict";
import { createSink } from "../src/sink.js";

// Made up for these tests: not a real hub, device, key or token.
const HOST = "hub.example.test";
const KEY = Buffer.from("not-a-real-key-only-for-tests").toString("base64");
const API = "https://ox.example.test/ox-api";
const OPENX = {
  GAMENIGHT_IOT_CONNECTION: `HostName=${HOST};DeviceId=voice-device;SharedAccessKey=${KEY}`,
  GAMENIGHT_IOTHUB_SERVICE: `HostName=${HOST};SharedAccessKeyName=service;SharedAccessKey=${KEY}`,
  GAMENIGHT_TWIN_DEVICES: "band-a, band-b",
  GAMENIGHT_OX_TOKEN: "test-token",
  GAMENIGHT_OX_API: API,
};
const SESSION = "2026-12-29T20:00:00.000Z";
const NOON = Date.parse("2026-12-29T20:05:00Z");
const AUDIO = Buffer.from("OggS fake audio");
const UTTERANCE = { user: "123456789", name: "Player", startMs: Date.parse("2026-12-29T20:01:02.345Z"), duration: 2.4, audio: AUDIO };

/** A fetch that records every call. `files` is the status the upload answers; everything else answers 204. */
function recorder({ files = 201 } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init, json: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    return new Response(null, { status: url.startsWith(`${API}/files`) ? files : 204 });
  };
  return { fetch, calls };
}

const quiet = (t) => t.mock.method(console, "warn", () => {});
const openx = (fetch, env = OPENX) => createSink(env, { fetch, sleep: async () => {}, now: () => NOON });
const isUpload = (c) => c.url.startsWith(`${API}/files`);
const isEvent = (c) => c.url.includes("/messages/events");
const isTwin = (c) => c.url.includes("/twins/");

test("without OpenX settings, or with a blank one, it posts to the receiver", () => {
  assert.match(createSink({}).describe, /^posting utterances to http:\/\/receiver:8420\/voice$/);
  assert.match(createSink({ GAMENIGHT_IOT_CONNECTION: "  " }).describe, /^posting utterances/);
  assert.match(createSink(OPENX).describe, /^sending to IoT Hub, with 2 band twins$/);
});

test("the receiver path is unchanged", async () => {
  const { fetch, calls } = recorder();
  const sink = createSink({ GAMENIGHT_VOICE_URL: "http://localhost:8420/voice" }, { fetch });
  await sink.failClosed();
  await sink.started(SESSION, "123456789");
  await sink.utterance(SESSION, UTTERANCE);
  await sink.stopped(SESSION, "auto");

  assert.equal(calls.length, 1, "only the utterance is sent");
  const [call] = calls;
  assert.equal(call.url, "http://localhost:8420/voice?user=123456789&name=Player&start=2026-12-29T20%3A01%3A02.345Z&duration=2.400");
  assert.equal(call.method, "POST");
  assert.deepEqual(call.headers, { "content-type": "audio/ogg" });
  assert.equal(call.body, AUDIO);
});

test("the upload comes before the event, and the event names the file", async () => {
  const { fetch, calls } = recorder();
  await openx(fetch).utterance(SESSION, UTTERANCE);

  assert.deepEqual(calls.map((c) => (isUpload(c) ? "upload" : isEvent(c) ? "event" : c.url)), ["upload", "event"]);
  const [upload, event] = calls;
  const name = "voice/2026-12-29T20-00-00-000Z/2026-12-29T20-01-02-345Z-123456789.ogg";
  assert.equal(upload.url, `${API}/files?name=${encodeURIComponent(name)}`);
  assert.equal(upload.headers.Authorization, "Bearer test-token");
  assert.equal(upload.headers["Content-Type"], "audio/ogg");
  assert.equal(upload.body, AUDIO);
  assert.deepEqual(event.json, {
    src: "voice",
    type: "utterance",
    session: SESSION,
    user: "123456789",
    name: "Player",
    start: "2026-12-29T20:01:02.345Z",
    duration: 2.4,
    file: name,
  });
});

test("a failed upload sends the message with file:null", async (t) => {
  quiet(t);
  const { fetch, calls } = recorder({ files: 500 });
  await openx(fetch).utterance(SESSION, UTTERANCE);
  assert.equal(calls.filter(isUpload).length, 4, "the upload is retried three times first");
  assert.equal(calls.filter(isEvent).at(-1).json.file, null);
});

test("a 409 counts as uploaded", async () => {
  const { fetch, calls } = recorder({ files: 409 });
  await openx(fetch).utterance(SESSION, UTTERANCE);
  assert.equal(calls.filter(isUpload).length, 1);
  assert.match(calls.filter(isEvent)[0].json.file, /^voice\/2026-12-29T20-00-00-000Z\//);
});

test("with no token, nothing is uploaded and file is null", async () => {
  const { fetch, calls } = recorder();
  const sink = openx(fetch, { ...OPENX, GAMENIGHT_OX_TOKEN: "" });
  assert.ok(sink.warnings.some((w) => w.includes("GAMENIGHT_OX_TOKEN")));
  await sink.utterance(SESSION, UTTERANCE);
  assert.equal(calls.filter(isUpload).length, 0);
  assert.equal(calls.filter(isEvent)[0].json.file, null);
});

test("start sets every twin recording, with the session, and sends session.started", async () => {
  const { fetch, calls } = recorder();
  await openx(fetch).started(SESSION, "123456789");

  const twins = calls.filter(isTwin);
  assert.deepEqual(twins.map((c) => c.url.match(/twins\/([^?]+)/)[1]), ["band-a", "band-b"]);
  for (const c of twins) assert.deepEqual(c.json, { properties: { desired: { recording: true, session: SESSION } } });
  assert.deepEqual(calls.filter(isEvent).map((c) => c.json), [
    { src: "session", type: "session.started", session: SESSION, ts: "2026-12-29T20:05:00.000Z", by: "123456789" },
  ]);
});

test("stop sets every twin to stop, and sends session.stopped", async () => {
  const { fetch, calls } = recorder();
  await openx(fetch).stopped(SESSION, "auto");

  const twins = calls.filter(isTwin);
  assert.equal(twins.length, 2);
  for (const c of twins) assert.deepEqual(c.json, { properties: { desired: { recording: false } } });
  assert.deepEqual(calls.filter(isEvent).map((c) => c.json), [
    { src: "session", type: "session.stopped", session: SESSION, ts: "2026-12-29T20:05:00.000Z", by: "auto" },
  ]);
});

test("startup tells every twin to stop, and sends nothing else", async () => {
  const { fetch, calls } = recorder();
  await openx(fetch).failClosed();
  assert.equal(calls.length, 2);
  assert.ok(calls.every(isTwin));
  for (const c of calls) assert.deepEqual(c.json, { properties: { desired: { recording: false } } });
});

test("a failed twin doesn't stop the others", async (t) => {
  quiet(t);
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    return new Response(null, { status: url.includes("band-a") ? 404 : 204 });
  };
  await openx(fetch).failClosed();
  assert.ok(calls.some((u) => u.includes("band-b")));
});

test("no twin write touches the tags", async () => {
  const { fetch, calls } = recorder();
  const sink = openx(fetch);
  await sink.failClosed();
  await sink.started(SESSION, "123456789");
  await sink.stopped(SESSION, "123456789");
  const twins = calls.filter(isTwin);
  assert.equal(twins.length, 6);
  for (const c of twins) {
    assert.deepEqual(Object.keys(c.json), ["properties"]);
    assert.deepEqual(Object.keys(c.json.properties), ["desired"]);
    assert.ok(!c.body.includes("tags"));
  }
});

test("without the service policy or the bands, it warns and sets no twins", async () => {
  const { fetch, calls } = recorder();
  const sink = openx(fetch, { ...OPENX, GAMENIGHT_IOTHUB_SERVICE: "" });
  assert.match(sink.describe, /with no band twins/);
  assert.ok(sink.warnings.some((w) => w.includes("GAMENIGHT_IOTHUB_SERVICE")));
  await sink.failClosed();
  await sink.started(SESSION, "123456789");
  assert.equal(calls.filter(isTwin).length, 0);
  assert.equal(calls.filter(isEvent).length, 1);
});
