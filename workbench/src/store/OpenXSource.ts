/**
 * Sessions read from the game-night OpenX workspace, through two warm queries saved on its surface
 * (openx/README.md, Step 6):
 *
 * - `sessions`: the voice bot's session.started and session.stopped messages, newest first;
 * - `window`: every message that arrived between `window_start` and `window_end`, oldest first.
 *
 * A session's name is its ID, which is its start time. Loading one reads its window, from two minutes before its
 * start to two minutes after its stop, in slices: a slice the engine cuts short (`Truncated`) is read again in
 * halves, so a night is never one oversized answer, and each slice goes straight into the builder. Band messages
 * carry no session (the test sketch has no recording control), so they belong to whichever window they arrive in.
 *
 * The key goes only in the Authorization header. No message, error or result repeats it.
 */
import { type Session, SessionBuilder } from "../session/parse.ts";
import { type Column, decodeRows, type DecodedRow } from "../session/rows.ts";
import { SessionCache } from "./SessionCache.ts";
import type { SessionListing, SessionSource } from "./SessionSource.ts";

export const SESSIONS_QUERY = "sessions";
export const WINDOW_QUERY = "window";

/** Read this far either side of a session's start and stop. */
export const MARGIN_MS = 2 * 60_000;
/** How much of a night one `window` call asks for; halved while the engine cuts the answer short. */
export const SLICE_MS = 15 * 60_000;
const MIN_SLICE_MS = 60_000;
/** A session that never stopped is read to now, but never past this long after its start. */
const MAX_OPEN_MS = 12 * 3_600_000;
/** A session stopped at least this long ago has had its late arrivals, so its parse is kept. */
const SETTLED_MS = 5 * 60_000;
const RETRIES = 3;
const FILE_PAGE = 1000;

/** What the engine says when it couldn't reach the cluster, which a stopped cluster looks like. */
const ENGINE_DOWN = new Set(["ENGINE_UNAVAILABLE", "ENGINE_TIMEOUT", "ENGINE_HOST_NOT_FOUND"]);
const KEY_RIGHTS = "Workspace.WarmQuery.Run and Workspace.Files.Read";

export interface OpenXConfig {
  /** OpenX's API, such as https://openx.fathym.com/ox-api */
  api: string;
  /** An OpenX API key with Workspace.WarmQuery.Run and Workspace.Files.Read. */
  token: string;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  sliceMs?: number;
}

interface Found {
  id: string;
  startedAt?: number;
  startedArrival?: number;
  stoppedAt?: number;
  stoppedArrival?: number;
}

interface Answer {
  rows: DecodedRow[];
  truncated: boolean;
}

export class OpenXSource implements SessionSource {
  readonly demo = false;
  readonly note = undefined;
  #cache = new SessionCache();
  #files = new Map<string, Set<string> | string>();
  #fetch: typeof fetch;
  #now: () => number;
  #sleep: (ms: number) => Promise<void>;
  #api: string;

  constructor(readonly config: OpenXConfig) {
    this.#fetch = config.fetch ?? globalThis.fetch;
    this.#now = config.now ?? Date.now;
    this.#sleep = config.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#api = config.api.replace(/\/+$/, "");
  }

  async list(): Promise<SessionListing[]> {
    return (await this.#sessions()).map((f) => {
      const start = f.startedAt ?? (Date.parse(f.id) || undefined);
      return {
        name: f.id,
        start: start === undefined ? undefined : new Date(start).toISOString(),
        end: f.stoppedAt === undefined ? undefined : new Date(f.stoppedAt).toISOString(),
        minutes: start !== undefined && f.stoppedAt !== undefined ? Math.round((f.stoppedAt - start) / 6000) / 10 : undefined,
        open: f.stoppedAt === undefined ? true : undefined,
      };
    });
  }

  async load(name?: string): Promise<Session> {
    const found = await this.#sessions();
    if (found.length === 0) {
      throw new Error(
        "No sessions in the game-night workspace yet: no session.started has arrived. Start one with /gamenight start, " +
          "with the voice bot's OpenX settings in place (server/README.md, Step 7b).",
      );
    }
    const pick = name ? found.find((f) => f.id === name) : found[0];
    if (!pick) throw new Error(`No session named "${name}". Known sessions: ${found.slice(0, 10).map((f) => f.id).join(", ")}.`);

    const key = `${pick.stoppedArrival ?? "open"}`;
    const hit = this.#cache.get(pick.id, key);
    if (hit) return hit;

    const begin = (pick.startedArrival ?? pick.startedAt ?? Date.parse(pick.id)) - MARGIN_MS;
    const stop = pick.stoppedArrival ?? pick.stoppedAt;
    const end = stop !== undefined ? stop + MARGIN_MS : Math.min(this.#now(), begin + MAX_OPEN_MS);

    const builder = new SessionBuilder(pick.id, "openx");
    let lineNo = 0;
    const feed = (rows: DecodedRow[]) => {
      for (const row of rows) {
        lineNo++;
        if ("problem" in row) builder.addProblem(lineNo, row.problem);
        else builder.add(row.body, row.arrival, lineNo);
      }
    };
    const slice = this.config.sliceMs ?? SLICE_MS;
    for (let from = begin; from < end; from += slice) await this.#window(from, Math.min(end, from + slice), feed);
    if (stop === undefined) builder.note("No session.stopped has arrived: it may still be recording, so this reads to now.");
    const session = builder.finish();

    await this.#listFiles(session);
    const files = this.#files.get(session.name);
    if (typeof files === "string") session.notes.push(`Audio files weren't checked: ${files}`);

    if (stop !== undefined && this.#now() - stop > SETTLED_MS) this.#cache.set(pick.id, key, session);
    return session;
  }

  fileCheck(session: Session): ((file: string) => boolean) | undefined {
    const files = this.#files.get(session.name);
    return files instanceof Set ? (file) => files.has(file) : undefined;
  }

  /** Every session the `sessions` query sees, newest first. */
  async #sessions(): Promise<Found[]> {
    const { rows } = await this.#query(SESSIONS_QUERY, {});
    const byId = new Map<string, Found>();
    for (const row of rows) {
      if ("problem" in row) continue;
      const b = row.body;
      if (b.src !== "session" || typeof b.session !== "string") continue;
      const f = byId.get(b.session) ?? { id: b.session };
      const ts = Date.parse(String(b.ts));
      if (b.type === "session.started") {
        f.startedAt = Number.isNaN(ts) ? undefined : ts;
        f.startedArrival = row.arrival;
      } else if (b.type === "session.stopped") {
        f.stoppedAt = Number.isNaN(ts) ? undefined : ts;
        f.stoppedArrival = row.arrival;
      }
      byId.set(b.session, f);
    }
    const startOf = (f: Found) => f.startedArrival ?? f.startedAt ?? (Date.parse(f.id) || 0);
    return [...byId.values()].sort((a, b) => startOf(b) - startOf(a));
  }

  /** One slice of a window, read again in halves while the engine cuts it short. */
  async #window(from: number, to: number, feed: (rows: DecodedRow[]) => void): Promise<void> {
    const answer = await this.#query(WINDOW_QUERY, {
      window_start: new Date(from).toISOString(),
      window_end: new Date(to).toISOString(),
    });
    if (!answer.truncated) return feed(answer.rows);
    if (to - from <= MIN_SLICE_MS) {
      throw new Error(`OpenX cut a single minute of the night short (from ${new Date(from).toISOString()}), so it can't be read whole.`);
    }
    const mid = from + Math.floor((to - from) / 2);
    await this.#window(from, mid, feed);
    await this.#window(mid, to, feed);
  }

  /** Runs a saved warm query and returns its one output's rows. */
  async #query(lookup: string, params: Record<string, string>): Promise<Answer> {
    const url = new URL(`${this.#api}/warm-queries/${encodeURIComponent(lookup)}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await this.#get(url, `the warm query "${lookup}"`);
    if (!res.ok) throw new Error(await this.#refusal(res, lookup));
    const json = await res.json() as { Outputs?: Record<string, Output> };
    const outputs = json.Outputs ?? {};
    const output = outputs.result ?? Object.values(outputs)[0];
    if (!output) throw new Error(`The warm query "${lookup}" answered no output.`);
    if (output.Status === "Failed" || output.Status === "Skipped") {
      const why = [output.Message, output.Remedy].filter(Boolean).join(" ");
      const down = output.Code && ENGINE_DOWN.has(output.Code)
        ? " Is the workspace's cluster running? Start it in Cloud → Data → Data Fabric (openx/README.md, \"Between game nights\")."
        : "";
      throw new Error(`The warm query "${lookup}" ${output.Status === "Failed" ? "failed" : "was skipped"}${output.Code ? ` (${output.Code})` : ""}: ${why || "no reason given."}${down}`);
    }
    return { rows: decodeRows(output.Columns, output.Rows), truncated: !!output.Page?.Truncated };
  }

  /** Lists the session's audio, a page at a time. The folder is taken from an utterance's own `file`. */
  async #listFiles(session: Session) {
    const sample = session.voice.find((u) => u.file !== null)?.file;
    if (!sample) return;
    const prefix = sample.slice(0, sample.lastIndexOf("/") + 1);
    const names = new Set<string>();
    let cursor: string | undefined;
    do {
      const url = new URL(`${this.#api}/files`);
      url.searchParams.set("prefix", prefix);
      url.searchParams.set("limit", String(FILE_PAGE));
      if (cursor) url.searchParams.set("cursor", cursor);
      let res: Response;
      try {
        res = await this.#get(url, "the file listing");
      } catch (err) {
        this.#files.set(session.name, (err as Error).message);
        return;
      }
      if (!res.ok) {
        this.#files.set(
          session.name,
          res.status === 403
            ? `the key lacks Workspace.Files.Read. Mint one with ${KEY_RIGHTS} (openx/README.md, Step 8).`
            : `the file listing answered ${res.status}.`,
        );
        await res.body?.cancel();
        return;
      }
      const page = await res.json() as { Files?: { Name?: string }[]; Cursor?: string; HasMore?: boolean };
      for (const f of page.Files ?? []) if (typeof f.Name === "string") names.add(f.Name);
      cursor = page.HasMore && page.Cursor ? page.Cursor : undefined;
    } while (cursor);
    this.#files.set(session.name, names);
  }

  /** A GET with the key, tried again on a network error, 429 or 5xx. */
  async #get(url: URL, what: string): Promise<Response> {
    let lastError = "";
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt > 0) await this.#sleep(500 * 2 ** (attempt - 1) + Math.random() * 250);
      try {
        const res = await this.#fetch(url, { headers: { Authorization: `Bearer ${this.config.token}`, Accept: "application/json" } });
        if (res.status !== 429 && res.status < 500) return res;
        lastError = `${res.status}`;
        if (attempt === RETRIES) return res;
        await res.body?.cancel();
      } catch (err) {
        lastError = (err as Error).message;
      }
    }
    throw new Error(`Couldn't reach OpenX for ${what} at ${this.#api} (${lastError}). Check the network, and GAMENIGHT_OX_API.`);
  }

  /** What a refused call means, and what to do about it. */
  async #refusal(res: Response, lookup: string): Promise<string> {
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    const code = typeof body.Code === "string" ? body.Code : undefined;
    const message = typeof (body.Messages as Record<string, unknown> | undefined)?.Error === "string"
      ? (body.Messages as Record<string, string>).Error
      : [body.Reason, body.Remedy].filter((x) => typeof x === "string").join(" ") || (typeof body.Message === "string" ? body.Message : "");
    switch (res.status) {
      case 401:
        return `OpenX refused the key (401). Keys last at most 30 days: mint a new one with ${KEY_RIGHTS} (openx/README.md, Step 8), and set FATHYM_OX_SERVICE_JWT to it.`;
      case 403: {
        const missing = Array.isArray(body.MissingRights) ? body.MissingRights.join(", ") : undefined;
        return `The key may not run the warm query "${lookup}"${missing ? `: it lacks ${missing}` : ""}. Mint one with ${KEY_RIGHTS} (openx/README.md, Step 8).`;
      }
      case 404:
        return `No saved warm query "${lookup}" in the workspace. Add it on the game-night surface and Deploy (openx/README.md, Step 6).`;
      case 409:
        return code === "WARM_QUERY_NOT_DEPLOYED"
          ? `The warm query "${lookup}" is saved but not deployed: Deploy the workspace (openx/README.md, Step 6).`
          : `OpenX can't run the warm query "${lookup}" yet${code ? ` (${code})` : ""}: ${message || "no reason given."}`;
      default:
        return `OpenX answered ${res.status} for the warm query "${lookup}"${code ? ` (${code})` : ""}${message ? `: ${message}` : "."}`;
    }
  }
}

interface Output {
  Status?: string;
  Code?: string;
  Message?: string;
  Remedy?: string;
  Columns?: Column[];
  Rows?: unknown[];
  Page?: { Truncated?: boolean; Reason?: string };
}
