/**
 * game-night voice relay. Joins a Discord voice channel on /gamenight start and captures each
 * game-night player's utterances as Ogg Opus, stamped on this machine's clock. With OpenX settings
 * (GAMENIGHT_IOT_CONNECTION), it uploads each clip to the workspace, sends its message and the
 * session's start and stop to IoT Hub, and sets every band's twin to record only while a session is
 * on. Without them, it posts each utterance to GAMENIGHT_VOICE_URL, the receiver (sink.js).
 *
 * Capture only, like the Impostor plugin: no transcription, no game state, nothing decided here.
 * The workbench transcribes and lines words up with meetings and biometrics.
 */
import { Client, Events, GatewayIntentBits, MessageFlags, SlashCommandBuilder } from "discord.js";
import {
  EndBehaviorType,
  entersState,
  getVoiceConnection,
  getVoiceConnections,
  joinVoiceChannel,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import { encodeOggOpus } from "./ogg.js";
import { createSink } from "./sink.js";
import { Utterance } from "./utterance.js";

const sink = createSink(process.env);
const UTTERANCE_ENDS_AFTER_MS = 1000; // this much silence closes an utterance

// Discord ids of the people who agreed to be recorded. Only they can start a recording, and only their
// audio is subscribed to, so nobody else's is ever decrypted or posted. Unset means nobody: fails closed.
const PLAYERS = new Set((process.env.GAMENIGHT_PLAYERS ?? "").split(",").map((id) => id.trim()).filter(Boolean));

const command = new SlashCommandBuilder()
  .setName("gamenight")
  .setDescription("Record this voice channel for game night")
  .addSubcommand((s) => s.setName("start").setDescription("Join your voice channel and start recording"))
  .addSubcommand((s) => s.setName("stop").setDescription("Stop recording and leave"));

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
const statusChannels = new Map(); // guild id → the text channel /gamenight start ran in
const sessions = new Map(); // guild id → { session, by }: the recording on now, and who stopped it
const inflight = new Set(); // sends still going, awaited on shutdown

function track(promise) {
  const p = promise.catch((err) => console.warn(`send failed: ${err.message}`)).finally(() => inflight.delete(p));
  inflight.add(p);
}

async function register(guild) {
  try {
    await guild.commands.set([command]);
  } catch (err) {
    console.error(`couldn't add /gamenight to ${guild.name}: ${err.message}`);
  }
}

client.once(Events.ClientReady, async (c) => {
  await Promise.all(c.guilds.cache.map(register));
  console.log(`ready as ${c.user.tag} in ${c.guilds.cache.size} server(s); ${PLAYERS.size} player(s) may be recorded`);
  if (PLAYERS.size === 0) console.warn("GAMENIGHT_PLAYERS is empty: nobody can start a recording");
});
client.on(Events.GuildCreate, register);

client.on(Events.InteractionCreate, (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "gamenight" || !interaction.guild) return;
  handle(interaction).catch((err) => console.error(`/gamenight failed: ${err.message}`));
});

async function handle(interaction) {
  const { guild } = interaction;

  if (interaction.options.getSubcommand() === "stop") {
    await interaction.reply(
      stop(guild.id, interaction.user.id) ? "Stopped recording." : { content: "Not recording.", flags: MessageFlags.Ephemeral },
    );
    return;
  }

  if (!PLAYERS.has(interaction.user.id)) {
    await interaction.reply({ content: "Only game-night players can start a recording.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (getVoiceConnection(guild.id)) {
    await interaction.reply({ content: "Already recording.", flags: MessageFlags.Ephemeral });
    return;
  }
  const { channel } = (await guild.members.fetch(interaction.user.id)).voice;
  if (!channel) {
    await interaction.reply({ content: "Join a voice channel first, then run this again.", flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply(); // joining can take longer than Discord's 3 s reply window
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false, // a deafened bot receives no audio
    selfMute: true,
  });
  // Without a listener, a failed voice reconnect is an unhandled 'error' event and kills the process.
  // With one, the library's own resume/rejoin (and reconnectOrLeave) carry on.
  connection.on("error", (err) => console.warn(`voice connection error: ${err.message}`));
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  } catch {
    if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
    await interaction.editReply("Couldn't connect to the voice channel.");
    return;
  }

  // A session's ID is the time its recording started. However the recording ends (the command, no players
  // left, the bot moved, a failed reconnect, shutdown), the session ends with it.
  const session = new Date().toISOString();
  sessions.set(guild.id, { session, by: "auto" });
  track(sink.started(session, interaction.user.id));
  statusChannels.set(guild.id, interaction.channel);
  connection.once(VoiceConnectionStatus.Destroyed, () => {
    statusChannels.delete(guild.id);
    endSession(guild.id);
  });
  connection.on(VoiceConnectionStatus.Disconnected, () => reconnectOrLeave(connection));
  listen(connection, guild, session);
  console.log(`recording ${channel.name} in ${guild.name}`);
  await interaction.editReply(
    `🔴 Recording game-night players in ${channel}. Anyone can \`/gamenight stop\`, and I leave on my own when no players are left.`,
  );
}

function listen(connection, guild, session) {
  const { receiver } = connection;
  receiver.speaking.on("start", (userId) => {
    if (receiver.subscriptions.has(userId) || !PLAYERS.has(userId)) return;
    const utterance = new Utterance();
    receiver
      .subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: UTTERANCE_ENDS_AFTER_MS } })
      .on("data", (packet) => utterance.add(packet, Date.now()))
      .on("error", (err) => console.warn(`voice stream for ${userId} failed: ${err.message}`))
      // "close", not "end": a stream torn down with its connection closes without ending.
      .once("close", () => {
        if (!utterance.voiced) return;
        track(send(guild, userId, utterance, session));
      });
  });
}

async function send(guild, userId, utterance, session) {
  const member = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
  await sink.utterance(session, {
    user: userId,
    name: member?.displayName ?? "",
    startMs: utterance.startMs,
    duration: utterance.durationSeconds,
    audio: encodeOggOpus(utterance.packets),
  });
}

function endSession(guildId) {
  const ended = sessions.get(guildId);
  if (!ended) return;
  sessions.delete(guildId);
  track(sink.stopped(ended.session, ended.by));
}

// `by` is the Discord id of whoever ran /gamenight stop, or "auto" when the bot stops on its own.
function stop(guildId, by = "auto") {
  const connection = getVoiceConnection(guildId);
  if (!connection) return false;
  const current = sessions.get(guildId);
  if (current) current.by = by;
  connection.destroy(); // also closes every open utterance, which then sends, and ends the session
  console.log(`stopped recording in ${client.guilds.cache.get(guildId)?.name ?? guildId}`);
  return true;
}

// A recoverable disconnect moves back to Signalling or Connecting within seconds; anything else
// (kicked, channel deleted) is final.
async function reconnectOrLeave(connection) {
  try {
    await Promise.race([
      entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
      entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
    ]);
  } catch {
    if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
  }
}

// Consent covers game night in the channel it started in, not wherever the bot ends up afterwards.
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const connection = getVoiceConnection(oldState.guild.id);
  // Someone dragged the bot elsewhere or disconnected it; joinConfig.channelId has already followed a drag.
  const moved = newState.id === client.user.id && oldState.channelId && newState.channelId !== oldState.channelId;
  if (!connection || (!moved && oldState.channelId !== connection.joinConfig.channelId)) return;
  if (!moved && oldState.channel?.members.some((m) => PLAYERS.has(m.id))) return;
  const status = statusChannels.get(oldState.guild.id);
  stop(oldState.guild.id);
  status
    ?.send(moved ? "Stopped recording: I was moved out of the voice channel." : "Stopped recording: no game-night players are left.")
    .catch(() => {});
});

async function shutdown() {
  for (const connection of getVoiceConnections().values()) connection.destroy();
  await new Promise((resolve) => setImmediate(resolve)); // let the closed streams queue their sends
  await Promise.allSettled(inflight);
  await client.destroy();
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

if (!process.env.DISCORD_TOKEN) {
  console.error("DISCORD_TOKEN is not set (see server/README.md, Discord voice relay)");
  process.exit(1);
}
console.log(`voice relay ${sink.describe}`);
for (const warning of sink.warnings) console.warn(warning);
await sink.failClosed(); // every band is told to stop before any command can start one
await client.login(process.env.DISCORD_TOKEN);
