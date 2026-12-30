/**
 * The game-night workbench. `fai run workbench/game-night.ts --mode MCP` serves it to an MCP client (the
 * repo's .mcp.json registers it with Claude Code), and OpenX can host this same file as its Entry.
 *
 * It reads the game-night OpenX workspace when FATHYM_OX_SERVICE_JWT and GAMENIGHT_OX_API are both set, else the
 * receiver's data folder in GAMENIGHT_DATA, else the synthetic demo session in fixtures/ (src/sourceConfig.ts).
 */
import { join } from "@std/path";
import { MCPMode, Workbench } from "@fathym/fai/workbenches";
import { GameNightTool } from "./src/GameNightTool.ts";
import { sourceConfig } from "./src/sourceConfig.ts";

export default Workbench("game-night", "Among Us as a lie detector: checks and lines up what a game night recorded.")
  .Tools({
    GameNight: GameNightTool(sourceConfig((name) => Deno.env.get(name), join(import.meta.dirname!, "fixtures"))),
  })
  .Modes({ MCP: MCPMode() });
