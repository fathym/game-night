# game-night workbench

The [fAI](https://jsr.io/@fathym/fai) workbench where a game night gets analyzed. It reads a night from
the game-night OpenX workspace, or from the home receiver's JSONL files (see the repo README's
[message formats](../README.md#message-formats)), and answers two questions about it: did everything
record, and what happened when, including how the wearer's body reacted.

`fai run` serves it over MCP from one file, [game-night.ts](game-night.ts). There is no server code to
write, and OpenX can host the same file later.

## Tools

| MCP tool | Answers | Arguments (all optional) |
|---|---|---|
| `gamenight-sessions` | Which recordings exist, newest first, with when each started and ended | `Limit` |
| `gamenight-check` | Did everything record: game events, voice and its audio, each band's streams (or an older recording's EmotiBit), their rates and dropouts, lost messages, and whether every sender's clock kept to OpenX's arrival times (for an EmotiBit recording, its delay from sync taps) | `Session` |
| `gamenight-timeline` | Joins, chat, rounds, meetings, votes, kills, ejections and who spoke, all on one clock, each with the wearer's EDA and heart rate at that moment and the rise that followed | `Session`, `Lobby`, `Round`, `From`, `To`, `Kinds`, `Device`, `EmotibitLagMs`, `Biometrics`, `Limit` |

`Session` defaults to the newest recording. Rounds are numbered within each lobby. The timeline keeps
roles, who made each kill, and dead players' ghost chat hidden until a round ends. `Device` picks whose
readings annotate it, such as `band:B01`.

## Use it from Claude Code

You need Deno 2.6 or later and the fai CLI (`deno run -A jsr:@fathym/fai/install`). If fai has never
run on this machine, run `fai telemetry status` once first. Its first-run notice prints to stdout, and
on the first launch that would corrupt the MCP stream.

1. Warm Deno's cache, and prove the setup, by running the tests: `cd workbench && deno task test`.
2. Start Claude Code at the repo root and approve the `game-night` server from [.mcp.json](../.mcp.json).
3. Ask something like *"Check the latest game-night session"* or *"What did Ada's body do when she
   was voted for?"*

With no settings, the workbench serves a synthetic demo session,
[fixtures/synthetic-demo.jsonl](fixtures/synthetic-demo.jsonl). Every result says so. The session is
four players and one round, and it contains a lost game event, an EDA dropout, a meeting that ends
twice, and a skin-conductance and heart-rate response to an accusation.
[test/synthetic.ts](test/synthetic.ts) generates it, and `deno task fixture` rewrites it.

To run the server without Claude Code: `deno task mcp`.

## Read a night from OpenX

Nights recorded through OpenX are read from the game-night workspace, through the two warm queries saved
on its surface ([openx/README.md](../openx/README.md), Step 6). The workbench needs two settings, in the
environment Claude Code starts from:

| Setting | Value |
|---|---|
| `FATHYM_OX_SERVICE_JWT` | An OpenX API key with Run saved queries and Read files ([openx/README.md](../openx/README.md), Step 8). Keys last at most 30 days. |
| `GAMENIGHT_OX_API` | `https://openx.fathym.com/ox-api` |

With both set, it reads OpenX. With neither, it reads `GAMENIGHT_DATA`, or serves the demo. With only one,
every result names the one that's missing. Keep the key out of every file in the repo.

- **The CLI.** Copy the key from your password manager, then in PowerShell at the repo root:

  ```powershell
  $env:FATHYM_OX_SERVICE_JWT = Get-Clipboard; $env:GAMENIGHT_OX_API = "https://openx.fathym.com/ox-api"; claude
  ```

  Copy something else afterwards. The settings last until that window closes.
- **The VS Code extension.** Set both as user environment variables, then restart VS Code. In PowerShell:
  `[Environment]::SetEnvironmentVariable("FATHYM_OX_SERVICE_JWT", (Get-Clipboard), "User")`, and the same
  for `GAMENIGHT_OX_API`. Clear them the same way, with `$null`, when you're done.

A session's name is its ID: the time `/gamenight start` ran. The workbench reads from two minutes before
it started to two minutes after it stopped, a quarter of an hour at a time. A band sends whenever it's on,
so its messages belong to whichever session's window they arrive in. If the workspace's cluster is
stopped, start it first (Cloud → Data → Data Fabric).

For a night from OpenX, the check also covers:
- each band's streams, rates, gaps, battery and contact. Charging, an unplugged lead and the first minutes
  on the wrist are given as reasons, not faults. A band on the test sketch isn't expected to send heart
  rate or skin responses: the sketch doesn't work them out;
- **every sender's clock.** For the game, the voice bot's session events and each band, each minute's 5th
  percentile of IoT Hub's arrival time minus the sender's own stamp must stay between −50 and +150 ms. A
  minute outside that is drift, and a step of more than 100 ms is a jump. No taps are needed;
- utterance audio, checked against the workspace's files.

## Your own recordings

Pull sessions from the server into the local `server/data/`, which is gitignored here too. These are
the commands from [server/README.md](../server/README.md#step-8-first-recorded-session), Step 8:

```sh
scp YOUR_USERNAME@192.168.x.y:docker/game-night/server/data/*.jsonl server/data/
scp -r YOUR_USERNAME@192.168.x.y:docker/game-night/server/data/voice server/data/
```

Then point `GAMENIGHT_DATA` at that folder, as an absolute path, in the environment Claude Code starts from.
For example, run `GAMENIGHT_DATA="$PWD/server/data" claude`. For the VS Code extension, set it as a
user environment variable and restart VS Code. Audio files are checked against `voice/` in that
folder.

**Sync taps,** for EmotiBit recordings. Check can measure how far each stream lags the game clock only
if the recording starts with sync taps. In the lobby, before the first round, do this three times, a few
seconds apart: tap the EmotiBit sharply while pressing Enter on a chat message and saying "now". Only
that stretch is searched, so movement during play can't be mistaken for a tap. The timeline then
corrects EmotiBit readings by the measured delay. Bands stamp their own samples and need no taps.

## How it's built

| Path | What |
|---|---|
| [game-night.ts](game-night.ts) | The entry: a fAI `Workbench` with one tool and MCP mode. [src/sourceConfig.ts](src/sourceConfig.ts) picks where it reads from its settings. |
| [src/GameNightTool.ts](src/GameNightTool.ts) | The `GameNight` tool. Each method runs the Operation of the same name on the tool's own steward, which shares one session source for the life of the process. |
| [src/operations.ts](src/operations.ts) | `Sessions`, `Check` and `Timeline` as steward Operations. Each validates its own input, because fAI 0.0.785 passes in-process and API-mode calls through unchecked. |
| [src/store/](src/store/) | Where sessions come from (`SessionSource`): `OpenXSource` reads the workspace through its saved queries, and `SessionStore` reads the data folder a line at a time, accepting only session names it listed itself. Both keep parses in a cache bounded by the samples it holds. |
| [src/session/](src/session/) | The analysis, in plain TypeScript with no fAI imports: `parse` (messages to a session, from either source), `rows` (OpenX's answers to messages), `band` (the band's messages), `samples`, `games` (rounds, meetings and votes, deduplicated), `sync` (tap detection), `clock` (the clock check), `check` and `timeline`. |
| [test/](test/) | The generators, unit tests for the analysis, the OpenX reader against a fake API and [fixtures/openx-response.json](fixtures/openx-response.json) (an answer in OpenX's shape, with made-up rows), an in-process test of the tool, an MCP test through `fai run`, and a slow memory test. |

`deno task test` runs everything. The memory test writes a four-hour night of about 450 MB to a temp
folder, reads it, and fails above 1 GiB of memory; `deno task test:quick` skips it.

stdio is the protocol channel, so anything in here that logs uses `console.error`. When the client
disconnects, fAI 0.0.785's stdio mode exits with "Top-level await promise never resolved". That is
expected. Each `fai run` writes `.logs/runtime-*.jsonl` into its working directory, and `.logs/` is
gitignored.

## Hosting in OpenX

The entry is already shaped the way OpenX hosts a workbench: Repo plus Ref, Entry
`workbench/game-night.ts`, Dockerfile left blank, MCP mode. A hosted copy is given no OpenX key
([openx/README.md](../openx/README.md), Step 9), so it serves only the synthetic demo. Real nights, with
everyone's readings and voices, are read on the hosts' own computers.
