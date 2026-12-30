/**
 * Rows from OpenX into messages. A warm query answers each output as `Columns` and `Rows`, and each `Devices` row
 * holds IoT Hub's arrival time (`EnqueuedTime`) and the message body (`RawData`). OpenX's docs show a row as a list
 * in the order of `Columns`; a record keyed by column name is read too.
 *
 * IoT Hub adds fields of its own to every stored body, the device's ID among them. They are dropped here, and the
 * workbench never shows them: a message names its sender in its own body (`src`, and `band` for a band).
 */

export interface Column {
  Name: string;
  Type?: string;
}

export type DecodedRow = { arrival: number; body: Record<string, unknown> } | { problem: string };

/** IoT Hub's own fields carry this prefix, such as the device's ID and its arrival time. */
const HUB_FIELD = "iothub-";

export function decodeRows(columns: Column[] | undefined, rows: unknown[] | undefined): DecodedRow[] {
  const names = (columns ?? []).map((c) => c.Name);
  const at = names.indexOf("EnqueuedTime");
  const raw = names.indexOf("RawData");
  return (rows ?? []).map((row): DecodedRow => {
    const cell = (name: string, index: number) =>
      Array.isArray(row) ? row[index] : row && typeof row === "object" ? (row as Record<string, unknown>)[name] : undefined;
    const arrival = timeOf(cell("EnqueuedTime", at));
    if (Number.isNaN(arrival)) return { problem: "row without a readable EnqueuedTime" };
    const body = bodyOf(cell("RawData", raw));
    if (!body) return { problem: "row whose RawData isn't a JSON object" };
    return { arrival, body };
  });
}

function timeOf(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return NaN;
}

function bodyOf(value: unknown): Record<string, unknown> | undefined {
  let o = value;
  if (typeof o === "string") {
    try {
      o = JSON.parse(o);
    } catch {
      return undefined;
    }
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (!k.startsWith(HUB_FIELD)) body[k] = v;
  }
  return body;
}
