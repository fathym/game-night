// Sends test messages to one Data Connection's IoT Hub device over HTTPS, the way a sender does, to
// check that messages reach the warm query (openx/README.md, Step 5's gate). It reads the device's
// connection string from GN_TEST_CONN and mints its own one-hour token. It never prints the string,
// the key, the token, the hub's name or the DeviceID.
//
// PowerShell, with the Connection's Device ConnStr (primary) copied to the clipboard:
//   $env:GN_TEST_CONN = Get-Clipboard; deno run --allow-env=GN_TEST_CONN --allow-net openx/send-test.ts 10 3; Remove-Item Env:GN_TEST_CONN
// The two numbers are how many messages, and the seconds between them. Each body is
// {"src":"test","n":<n>,"sent":"<time>"}.

const conn = Deno.env.get("GN_TEST_CONN")?.trim();
if (!conn) {
  console.error("GN_TEST_CONN is empty. Copy the Device ConnStr (primary) first.");
  Deno.exit(1);
}

const parts: Record<string, string> = Object.fromEntries(
  conn.split(";").filter((p) => p.includes("=")).map((p) => {
    const i = p.indexOf("=");
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }),
);
const { HostName: host, DeviceId: device, SharedAccessKey: key } = parts;
if (!host || !device || !key) {
  console.error("That isn't a device connection string: it needs HostName, DeviceId and SharedAccessKey.");
  Deno.exit(1);
}

const count = Number(Deno.args[0] ?? 10);
const gapSeconds = Number(Deno.args[1] ?? 3);

// IoT Hub's token: HMAC-SHA256 of "<url-encoded resource>\n<expiry>", keyed with the decoded device key.
async function sasToken(resource: string, keyBase64: string, ttlSeconds: number): Promise<string> {
  const se = Math.ceil(Date.now() / 1000) + ttlSeconds;
  const sr = encodeURIComponent(resource);
  const keyBytes = Uint8Array.from(atob(keyBase64), (c) => c.charCodeAt(0));
  const hmacKey = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(`${sr}\n${se}`)));
  const sig = encodeURIComponent(btoa(String.fromCharCode(...sigBytes)));
  return `SharedAccessSignature sr=${sr}&sig=${sig}&se=${se}`;
}

const auth = await sasToken(`${host}/devices/${device}`, key, 3600);
const url = `https://${host}/devices/${encodeURIComponent(device)}/messages/events?api-version=2020-09-30`;

let ok = 0;
for (let n = 1; n <= count; n++) {
  const sent = new Date().toISOString();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
        "iothub-contenttype": "application/json",
        "iothub-contentencoding": "utf-8",
        "iothub-messageid": `gn-test-${Date.now()}-${n}`,
      },
      body: JSON.stringify({ src: "test", n, sent }),
    });
    await res.body?.cancel();
    if (res.ok) ok++;
    console.log(`${n}/${count}  sent ${sent}  ->  ${res.status} ${res.statusText}`);
  } catch (err) {
    // The error names the URL, so the hub's name and the DeviceID are swapped out before printing.
    const why = String(err instanceof Error ? err.message : err).replaceAll(host, "<hub>").replaceAll(device, "<device>");
    console.log(`${n}/${count}  sent ${sent}  ->  failed: ${why}`);
  }
  if (n < count) await new Promise((r) => setTimeout(r, gapSeconds * 1000));
}
console.log(`${ok} of ${count} accepted.`);
