import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { deviceSender, parseConnectionString, sasToken, twinWriter } from "../src/iothub.js";

// Made up for these tests: not a real hub, device or key.
const HOST = "hub.example.test";
const DEVICE = "device-1";
const KEY = Buffer.from("not-a-real-key-only-for-tests").toString("base64");
const DEVICE_CONN = `HostName=${HOST};DeviceId=${DEVICE};SharedAccessKey=${KEY}`;
const SERVICE_CONN = `HostName=${HOST};SharedAccessKeyName=service;SharedAccessKey=${KEY}`;
const NOON = Date.parse("2026-12-29T12:00:00Z");
const noSleep = async () => {};

/** A fetch that answers with the scripted statuses in turn (or throws `error`), and records every call. */
function scripted(statuses, error) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init });
    if (error) throw error;
    return new Response(null, { status: statuses.shift() ?? 204 });
  };
  return { fetch, calls };
}

test("the token signs IoT Hub's documented string", () => {
  const sr = "hub.example.test%2Fdevices%2Fdevice-1";
  const sig = createHmac("sha256", Buffer.from(KEY, "base64")).update(`${sr}\n1767225600`).digest("base64");
  assert.equal(sasToken(`${HOST}/devices/${DEVICE}`, KEY, 1767225600), `SharedAccessSignature sr=${sr}&sig=${encodeURIComponent(sig)}&se=1767225600`);
  assert.match(sasToken(HOST, KEY, 1767225600, "service"), /&skn=service$/);
});

test("a connection string keeps its key's padding", () => {
  const parts = parseConnectionString(` HostName=${HOST} ; DeviceId=${DEVICE};SharedAccessKey=${KEY} `);
  assert.deepEqual(parts, { HostName: HOST, DeviceId: DEVICE, SharedAccessKey: KEY });
  assert.ok(KEY.endsWith("="));
});

test("a message goes to the device's events, with its headers", async () => {
  const { fetch, calls } = scripted([204]);
  assert.equal(await deviceSender(DEVICE_CONN, { fetch, sleep: noSleep, now: () => NOON }).send({ src: "session", type: "session.started" }), true);
  const [call] = calls;
  assert.equal(call.url, `https://${HOST}/devices/${DEVICE}/messages/events?api-version=2020-09-30`);
  assert.equal(call.method, "POST");
  assert.match(call.headers.Authorization, /^SharedAccessSignature sr=hub\.example\.test%2Fdevices%2Fdevice-1&sig=/);
  assert.equal(call.headers["iothub-contenttype"], "application/json");
  assert.equal(call.headers["iothub-contentencoding"], "utf-8");
  assert.ok(call.headers["iothub-messageid"]);
  assert.deepEqual(JSON.parse(call.body), { src: "session", type: "session.started" });
});

test("a 401 mints a new token once, then gives up", async (t) => {
  t.mock.method(console, "warn", () => {});
  const once = scripted([401, 204]);
  assert.equal(await deviceSender(DEVICE_CONN, { fetch: once.fetch, sleep: noSleep }).send({ type: "t" }), true);
  assert.equal(once.calls.length, 2);
  const twice = scripted([401, 401, 204]);
  assert.equal(await deviceSender(DEVICE_CONN, { fetch: twice.fetch, sleep: noSleep }).send({ type: "t" }), false);
  assert.equal(twice.calls.length, 2);
});

test("server errors and throttling are retried three times, with one message id", async (t) => {
  t.mock.method(console, "warn", () => {});
  const ok = scripted([500, 503, 204]);
  assert.equal(await deviceSender(DEVICE_CONN, { fetch: ok.fetch, sleep: noSleep }).send({ type: "t" }), true);
  assert.equal(new Set(ok.calls.map((c) => c.headers["iothub-messageid"])).size, 1);
  const busy = scripted([429, 429, 429, 429, 204]);
  assert.equal(await deviceSender(DEVICE_CONN, { fetch: busy.fetch, sleep: noSleep }).send({ type: "t" }), false);
  assert.equal(busy.calls.length, 4);
});

test("other client errors aren't retried", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { fetch, calls } = scripted([400, 204]);
  assert.equal(await deviceSender(DEVICE_CONN, { fetch, sleep: noSleep }).send({ type: "t" }), false);
  assert.equal(calls.length, 1);
});

test("a network error is retried, and logged without the hub or the device", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { fetch, calls } = scripted([], new Error(`getaddrinfo ENOTFOUND ${HOST} for ${DEVICE}`));
  assert.equal(await deviceSender(DEVICE_CONN, { fetch, sleep: noSleep }).send({ type: "t" }), false);
  assert.equal(calls.length, 4);
  const logged = warn.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.ok(!logged.includes(HOST) && !logged.includes(DEVICE), logged);
});

test("a twin patch sends desired properties only, signed with the service policy", async () => {
  const { fetch, calls } = scripted([200]);
  assert.equal(await twinWriter(SERVICE_CONN, { fetch, sleep: noSleep }).patch("band-id", { recording: false }, "band twin 1 of 1"), true);
  const [call] = calls;
  assert.equal(call.method, "PATCH");
  assert.equal(call.url, `https://${HOST}/twins/band-id?api-version=2021-04-12`);
  assert.match(call.headers.Authorization, /&skn=service$/);
  assert.deepEqual(JSON.parse(call.body), { properties: { desired: { recording: false } } });
});

test("a refused twin is logged by its label, not its DeviceID", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { fetch } = scripted([404]);
  assert.equal(await twinWriter(SERVICE_CONN, { fetch, sleep: noSleep }).patch("band-id", { recording: true }, "band twin 2 of 5"), false);
  const logged = warn.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logged, /band twin 2 of 5: 404/);
  assert.ok(!logged.includes("band-id"));
});

test("a device string without its key is refused without echoing it", () => {
  assert.throws(() => deviceSender(`HostName=${HOST};DeviceId=${DEVICE}`), (err) => !err.message.includes(HOST));
});
