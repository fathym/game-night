/**
 * The workspace's file storage, for utterance audio (openx/README.md, Step 8). OpenX never overwrites a file: a
 * name that exists already answers 409, which counts as uploaded.
 */
import { withRetry } from "./iothub.js";

export const DEFAULT_API = "https://openx.fathym.com/ox-api";

/** `voice/<session>/<start>-<user>.ogg`, with `:` and `.` in the times made `-`, as the receiver names its files. */
export const clipName = (session, start, user) =>
  `voice/${session.replace(/[:.]/g, "-")}/${start.replace(/[:.]/g, "-")}-${user}.ogg`;

/** Uploads one clip. Returns its name, or null if it couldn't be stored. */
export async function uploadClip({ api, token, name, audio, fetch = globalThis.fetch, sleep }) {
  try {
    const res = await withRetry(
      () =>
        fetch(`${api}/files?${new URLSearchParams({ name })}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "audio/ogg" },
          body: audio,
          signal: AbortSignal.timeout(30_000),
        }),
      { sleep },
    );
    await res.body?.cancel();
    if (res.ok || res.status === 409) return name;
    console.warn(`OpenX refused an utterance's audio: ${res.status}`);
  } catch (err) {
    console.warn(`couldn't upload an utterance's audio to OpenX: ${err.message}`);
  }
  return null;
}
