/**
 * IoT Hub over HTTPS, with no SDK: the voice device's messages (device to cloud) and the bands' device twins (the
 * hub's service policy). Tokens are minted here, for one hour, and renewed at 80%, as the band does
 * (band/FIRMWARE.md). Nothing logged here names the hub, a device or a key.
 */
import { createHmac, randomUUID } from "node:crypto";

const DEVICE_API = "2020-09-30";
const TWIN_API = "2021-04-12";
const TOKEN_TTL_S = 3600;
const BACKOFF_MS = [500, 1000, 2000];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `Name=value;…` into an object. The key is base64 and can end in `=`, so each part splits on its first `=`. */
export function parseConnectionString(text) {
  return Object.fromEntries(
    text
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part.indexOf("=") > 0)
      .map((part) => [part.slice(0, part.indexOf("=")).trim(), part.slice(part.indexOf("=") + 1).trim()]),
  );
}

/**
 * IoT Hub's token: HMAC-SHA256, keyed with the decoded key, over `{url-encoded resource}\n{expiry}`. The signed
 * `sr` is exactly the one sent. A policy's token (the hub's `service`) also names the policy in `skn`.
 */
export function sasToken(resource, keyBase64, expiry, policy) {
  const sr = encodeURIComponent(resource);
  const sig = createHmac("sha256", Buffer.from(keyBase64, "base64")).update(`${sr}\n${expiry}`).digest("base64");
  return `SharedAccessSignature sr=${sr}&sig=${encodeURIComponent(sig)}&se=${expiry}${policy ? `&skn=${encodeURIComponent(policy)}` : ""}`;
}

/** Worth another try: throttled (429) or the server's own failure (5xx). */
export const isRetryable = (status) => status === 429 || status >= 500;

/**
 * Sends a request, retrying at most three times, after 0.5 s, 1 s and 2 s plus jitter, on network errors, 429 and
 * 5xx. With `remint`, a 401 drops the token and tries again once. Returns the last response, or throws the last
 * network error.
 */
export async function withRetry(send, { remint, sleep = wait } = {}) {
  let reminted = false;
  for (let retries = 0; ; retries++) {
    try {
      const res = await send();
      if (res.status === 401 && remint && !reminted) {
        reminted = true;
        remint();
        await res.body?.cancel();
        retries--;
        continue;
      }
      if (!isRetryable(res.status) || retries === BACKOFF_MS.length) return res;
      await res.body?.cancel();
    } catch (err) {
      if (retries === BACKOFF_MS.length) throw err;
    }
    await sleep(BACKOFF_MS[retries] + Math.random() * 250);
  }
}

function tokens(resource, key, policy, now) {
  let token;
  let renewAt = 0;
  return {
    get() {
      if (!token || now() >= renewAt) {
        token = sasToken(resource, key, Math.ceil(now() / 1000) + TOKEN_TTL_S, policy);
        renewAt = now() + TOKEN_TTL_S * 800;
      }
      return token;
    },
    drop() {
      token = undefined;
    },
  };
}

function hider(...secrets) {
  return (text) => secrets.filter(Boolean).reduce((out, s) => out.replaceAll(s, "<hidden>"), String(text));
}

/** Sends JSON messages as one device, from its connection string (openx/README.md, Step 5). */
export function deviceSender(connectionString, { fetch = globalThis.fetch, sleep, now = Date.now } = {}) {
  const { HostName: host, DeviceId: device, SharedAccessKey: key } = parseConnectionString(connectionString);
  if (!host || !device || !key) {
    throw new Error("GAMENIGHT_IOT_CONNECTION isn't a device connection string: it needs HostName, DeviceId and SharedAccessKey");
  }
  const url = `https://${host}/devices/${encodeURIComponent(device)}/messages/events?api-version=${DEVICE_API}`;
  const token = tokens(`${host}/devices/${device}`, key, undefined, now);
  const hide = hider(host, device);

  return {
    /** True if IoT Hub took the message. */
    async send(body) {
      const messageId = randomUUID(); // one for every attempt, so a retry can be told apart by its MessageID
      const json = JSON.stringify(body);
      try {
        const res = await withRetry(
          () =>
            fetch(url, {
              method: "POST",
              headers: {
                Authorization: token.get(),
                "Content-Type": "application/json",
                // So OpenX's data store reads the body as JSON: the HTTPS form of the band's $.ct and $.ce.
                "iothub-contenttype": "application/json",
                "iothub-contentencoding": "utf-8",
                "iothub-messageid": messageId,
              },
              body: json,
              signal: AbortSignal.timeout(10_000),
            }),
          { remint: token.drop, sleep },
        );
        await res.body?.cancel();
        if (res.ok) return true;
        console.warn(`IoT Hub refused a ${body.type} message: ${res.status}`);
      } catch (err) {
        console.warn(`couldn't send a ${body.type} message to IoT Hub: ${hide(err.message)}`);
      }
      return false;
    },
  };
}

/**
 * Writes device twins' desired properties with the hub's `service` policy (openx/README.md, Step 7). Only
 * `properties.desired` is ever sent: OpenX owns the tags and reverts changes to them.
 */
export function twinWriter(serviceConnectionString, { fetch = globalThis.fetch, sleep, now = Date.now } = {}) {
  const { HostName: host, SharedAccessKeyName: policy, SharedAccessKey: key } = parseConnectionString(serviceConnectionString);
  if (!host || !policy || !key) {
    throw new Error("GAMENIGHT_IOTHUB_SERVICE isn't a policy connection string: it needs HostName, SharedAccessKeyName and SharedAccessKey");
  }
  const token = tokens(host, key, policy, now);
  const hide = hider(host);

  return {
    /** `label` names the twin in logs, so no DeviceID is printed. True if the hub took the patch. */
    async patch(deviceId, desired, label) {
      const url = `https://${host}/twins/${encodeURIComponent(deviceId)}?api-version=${TWIN_API}`;
      try {
        const res = await withRetry(
          () =>
            fetch(url, {
              method: "PATCH",
              headers: { Authorization: token.get(), "Content-Type": "application/json" },
              body: JSON.stringify({ properties: { desired } }),
              signal: AbortSignal.timeout(10_000),
            }),
          { remint: token.drop, sleep },
        );
        await res.body?.cancel();
        if (res.ok) return true;
        console.warn(`IoT Hub refused ${label}: ${res.status}`);
      } catch (err) {
        console.warn(`couldn't set ${label}: ${hider(host, deviceId)(hide(err.message))}`);
      }
      return false;
    },
  };
}
