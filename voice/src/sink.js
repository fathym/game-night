/**
 * Where the voice bot's captures go. One interface, two sinks:
 * - **OpenX**, when GAMENIGHT_IOT_CONNECTION is set. Each utterance's audio is uploaded to the workspace's file
 *   storage, then its message is sent as the `voice` device. Session events go the same way. Every band's twin is
 *   set to record on start and to stop on stop and at startup, so a band records only while a night is on.
 * - **The receiver**, otherwise, exactly as before: each utterance is posted to GAMENIGHT_VOICE_URL.
 *
 * Message shapes are the README's ("Message formats"). Nothing here decides anything about the game.
 */
import { deviceSender, twinWriter } from "./iothub.js";
import { clipName, DEFAULT_API, uploadClip } from "./openx.js";

export function createSink(env, deps = {}) {
  return env.GAMENIGHT_IOT_CONNECTION?.trim()
    ? openxSink(env, deps)
    : receiverSink(env.GAMENIGHT_VOICE_URL ?? "http://receiver:8420/voice", deps);
}

export function receiverSink(url, { fetch = globalThis.fetch } = {}) {
  return {
    describe: `posting utterances to ${url}`,
    warnings: [],
    async failClosed() {},
    async started() {},
    async stopped() {},
    // The body is the audio; who spoke and when ride in the query string.
    async utterance(_session, { user, name, startMs, duration, audio }) {
      const query = new URLSearchParams({
        user,
        name,
        start: new Date(startMs).toISOString(),
        duration: duration.toFixed(3),
      });
      try {
        const res = await fetch(`${url}?${query}`, {
          method: "POST",
          headers: { "content-type": "audio/ogg" },
          body: audio,
        });
        if (!res.ok) console.warn(`receiver returned ${res.status} for an utterance from ${user}: ${await res.text()}`);
      } catch (err) {
        console.warn(`couldn't post an utterance from ${user} to ${url}: ${err.message}`);
      }
    },
  };
}

export function openxSink(env, { fetch = globalThis.fetch, sleep, now = Date.now } = {}) {
  const device = deviceSender(env.GAMENIGHT_IOT_CONNECTION.trim(), { fetch, sleep, now });
  const bands = (env.GAMENIGHT_TWIN_DEVICES ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  const service = env.GAMENIGHT_IOTHUB_SERVICE?.trim();
  const api = env.GAMENIGHT_OX_API?.trim() || DEFAULT_API;
  const token = env.GAMENIGHT_OX_TOKEN?.trim();

  const warnings = [];
  let twins = null;
  if (!service || bands.length === 0) {
    warnings.push("GAMENIGHT_IOTHUB_SERVICE or GAMENIGHT_TWIN_DEVICES is empty: no band's twin will be set");
  } else {
    try {
      twins = twinWriter(service, { fetch, sleep, now });
    } catch (err) {
      warnings.push(`${err.message}: no band's twin will be set`);
    }
  }
  if (!token) warnings.push("GAMENIGHT_OX_TOKEN is empty: utterances are sent with file:null, and their audio isn't kept");

  // A failed write is logged and the others still go ahead.
  const setTwins = async (desired) => {
    if (!twins) return;
    await Promise.all(bands.map((id, i) => twins.patch(id, desired, `band twin ${i + 1} of ${bands.length}`)));
  };
  const sessionEvent = (type, session, by) =>
    device.send({ src: "session", type, session, ts: new Date(now()).toISOString(), by });

  return {
    describe: `sending to IoT Hub, with ${twins ? bands.length : "no"} band twins`,
    warnings,
    /** At startup: every band is told to stop, before any command is taken. */
    failClosed: () => setTwins({ recording: false }),
    async started(session, by) {
      await Promise.all([sessionEvent("session.started", session, by), setTwins({ recording: true, session })]);
    },
    async stopped(session, by) {
      await Promise.all([sessionEvent("session.stopped", session, by), setTwins({ recording: false })]);
    },
    // Upload first, so a message never points at a missing file: if the upload fails, `file` is null.
    async utterance(session, { user, name, startMs, duration, audio }) {
      const start = new Date(startMs).toISOString();
      const file = token ? await uploadClip({ api, token, name: clipName(session, start, user), audio, fetch, sleep }) : null;
      await device.send({
        src: "voice",
        type: "utterance",
        session,
        user,
        name,
        start,
        duration: Math.round(duration * 1000) / 1000,
        file,
      });
    },
  };
}
