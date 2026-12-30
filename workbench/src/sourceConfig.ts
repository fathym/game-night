/**
 * Where the workbench reads, from its settings, in order:
 * 1. The game-night OpenX workspace, when FATHYM_OX_SERVICE_JWT and GAMENIGHT_OX_API are both set. Both are asked
 *    for, so a host that one day hands a hosted copy its own key still serves only the demo until it's told where
 *    to read.
 * 2. GAMENIGHT_DATA, the receiver's data folder.
 * 3. The synthetic demo session in fixtures/.
 */
import type { GameNightConfig } from "./GameNightTool.ts";

export function sourceConfig(setting: (name: string) => string | undefined, fixtures: string): GameNightConfig {
  const read = (name: string) => setting(name)?.trim() || undefined;
  const token = read("FATHYM_OX_SERVICE_JWT");
  const api = read("GAMENIGHT_OX_API");
  const data = read("GAMENIGHT_DATA");
  const half = token && !api
    ? "FATHYM_OX_SERVICE_JWT is set but GAMENIGHT_OX_API isn't: set both to read the game-night OpenX workspace."
    : api && !token
    ? "GAMENIGHT_OX_API is set but FATHYM_OX_SERVICE_JWT isn't: set both to read the game-night OpenX workspace."
    : undefined;
  return {
    OpenX: token && api ? { Api: api, Token: token } : undefined,
    DataDir: data ?? fixtures,
    Demo: !data,
    Note: half,
  };
}
