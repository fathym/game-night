/**
 * Where the workbench's sessions come from. Two sources meet this, and the tool doesn't care which it has:
 * - SessionStore, the receiver's data folder of JSONL files (and the bundled synthetic demo);
 * - OpenXSource, the game-night OpenX workspace.
 */
import type { Session } from "../session/parse.ts";

export interface SessionListing {
  name: string;
  /** When the session started and stopped (for a receiver file, its first and last line). */
  start?: string;
  end?: string;
  minutes?: number;
  /** Receiver files only. */
  megabytes?: number;
  modified?: string;
  /** OpenX only: no stop has arrived, so it may still be recording. */
  open?: boolean;
}

export interface SessionSource {
  /** The bundled synthetic demo session, not real recordings. */
  readonly demo: boolean;
  /** Said with every result, such as a setting that is only half there. */
  readonly note?: string;
  /** Newest first. */
  list(): Promise<SessionListing[]>;
  /** A session by name, or the newest when no name is given. */
  load(name?: string): Promise<Session>;
  /** How to tell whether an utterance's audio exists, or undefined when this source can't tell. */
  fileCheck(session: Session): ((file: string) => boolean) | undefined;
}
