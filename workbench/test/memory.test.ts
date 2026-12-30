/**
 * A night that doesn't fit in one string still reads. This writes a four-hour receiver file with one EmotiBit (every
 * stock stream, as the Oscilloscope relays it) and eight bands at the firmware's full rate, about 350 MB and 25
 * million samples, then loads it and watches the process's memory. Not committed: it's written to a temp folder.
 *
 * It takes a while and a lot of disk, so `deno task test:quick` skips it.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { SessionStore } from "../src/store/SessionStore.ts";

const HOURS = 4;
const BANDS = 8;
const LIMIT_BYTES = 1024 ** 3;
const T0 = Date.UTC(2026, 9, 5, 20, 0, 0);

/** EmotiBit streams and their rates, as the stock Oscilloscope sends them. */
const EMOTIBIT: [string, number][] = [
  ["EDA", 15], ["PPG:IR", 25], ["PPG:RED", 25], ["PPG:GRN", 25],
  ["ACC:X", 25], ["ACC:Y", 25], ["ACC:Z", 25], ["GYRO:X", 25], ["GYRO:Y", 25], ["GYRO:Z", 25],
  ["MAG:X", 25], ["MAG:Y", 25], ["MAG:Z", 25], ["THERM", 7.5], ["SCR:FREQ", 3],
];
/** Band streams at the firmware's full rate: samples a second, and the interval between them (µs). */
const BAND: [string, number][] = [
  ["EDA", 20], ["PPG:GRN", 100], ["PPG:IR", 25], ["PPG:RED", 25], ["ACC:ACT", 2], ["THERM", 1], ["SCR:FREQ", 1],
];

async function writeLongNight(path: string): Promise<{ bytes: number; samples: number }> {
  const file = await Deno.open(path, { write: true, create: true, truncate: true });
  const writer = file.writable.getWriter();
  const encoder = new TextEncoder();
  let buffer = "", bytes = 0, samples = 0;
  const flush = async (force = false) => {
    if (!force && buffer.length < 1 << 20) return;
    const chunk = encoder.encode(buffer);
    bytes += chunk.length;
    buffer = "";
    await writer.write(chunk);
  };
  const values = (n: number, f: (k: number) => string) => Array.from({ length: n }, (_, k) => f(k)).join(",");
  const seq = new Array(BANDS).fill(0);
  for (let s = 0; s < HOURS * 3600; s++) {
    for (let p = 0; p < 10; p++) {
      const rx = new Date(T0 + s * 1000 + p * 100 + 180).toISOString();
      for (const [stream, hz] of EMOTIBIT) {
        // Samples in this 100 ms packet: hz/10, alternating up and down when it isn't whole.
        const n = Math.floor(((s * 10 + p + 1) * hz) / 10) - Math.floor(((s * 10 + p) * hz) / 10);
        if (n === 0) continue;
        samples += n;
        buffer += `{"address":"/EmotiBit/0/${stream}","args":[${values(n, (k) => (1000 + ((s + k) % 97) / 7).toFixed(4))}],"rx":"${rx}","src":"emotibit"}\n`;
      }
      if (p === 0 && s % 1 === 0 && (s * 5) % 4 === 0) {
        samples++;
        buffer += `{"address":"/EmotiBit/0/HR","args":[${72 + (s % 9)}],"rx":"${rx}","src":"emotibit"}\n`;
      }
    }
    const rx = new Date(T0 + s * 1000 + 60).toISOString();
    for (let b = 0; b < BANDS; b++) {
      const bt = 5_000_000 + s * 1_000_000, t = T0 * 1000 + s * 1_000_000;
      const d = BAND.map(([stream, n]) => {
        samples += n;
        return `{"s":"${stream}","bt":${bt},"t":${t},"dt":${Math.round(1e6 / n)},"v":[${values(n, (k) => String(118000 + ((s * 7 + k * 13) % 2000)))}]}`;
      });
      samples += 2;
      d.push(`{"s":"HR","bt":${bt + 400_000},"t":${t + 400_000},"dt":0,"v":[${70 + (s % 7)}]}`);
      d.push(`{"s":"BI","bt":${bt + 400_000},"t":${t + 400_000},"dt":0,"v":[${850 + (s % 40)}]}`);
      buffer += `{"src":"band","band":"B0${b + 1}","boot":1,"seq":${++seq[b]},"type":"data","session":null,"clock":{"src":"ntp","err":4.1,"age":${s % 600}},"d":[${d.join(",")}],"rx":"${rx}"}\n`;
      if (s % 15 === 0) {
        buffer += `{"src":"band","band":"B0${b + 1}","boot":1,"seq":${++seq[b]},"type":"status","session":null,"bat":${(95 - s / 360).toFixed(1)},"mv":3900,"crate":-20,"usb":false,"rssi":-50,"link":"mqtt","wrist":true,"contact":"ok","site":"lead","settling":false,"backlog":0,"fw":"1.0.0","rx":"${rx}"}\n`;
      }
    }
    await flush();
  }
  await flush(true);
  await writer.close();
  return { bytes, samples };
}

Deno.test({
  name: "slow: a four-hour night with an EmotiBit and eight bands reads in under 1 GiB",
  ignore: Deno.env.get("GAMENIGHT_QUICK") === "1",
}, async () => {
  const dir = await Deno.makeTempDir({ prefix: "game-night-memory-" });
  try {
    const { bytes, samples } = await writeLongNight(join(dir, "2026-10-05T20-00-00-000Z.jsonl"));
    assert(bytes > 300 * 1024 ** 2, `a long night: ${Math.round(bytes / 1024 ** 2)} MB`);
    let peak = Deno.memoryUsage().rss;
    const timer = setInterval(() => (peak = Math.max(peak, Deno.memoryUsage().rss)), 50);
    const started = performance.now();
    let session;
    try {
      session = await new SessionStore(dir).load();
    } finally {
      clearInterval(timer);
    }
    peak = Math.max(peak, Deno.memoryUsage().rss);
    const held = session.streams.reduce((n, s) => n + s.v.length, 0);
    console.log(
      `${Math.round(bytes / 1024 ** 2)} MB, ${(samples / 1e6).toFixed(1)} million samples, read in ` +
        `${((performance.now() - started) / 1000).toFixed(1)} s; peak RSS ${Math.round(peak / 1024 ** 2)} MB`,
    );
    assertEquals(held, samples);
    assertEquals(session.bands.length, BANDS);
    assertEquals(session.issueCount, 0);
    assert(peak < LIMIT_BYTES, `peak RSS ${Math.round(peak / 1024 ** 2)} MB`);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
