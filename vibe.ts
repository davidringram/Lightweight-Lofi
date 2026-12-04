// ~/dev/vibe/vibe.ts
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse } from "node:path";

const MUSIC_SOCKET = "/tmp/vibe-mpv.sock";
const AMBIENT_SOCKET = "/tmp/vibe-ambient.sock";
const AMBIENT_DIR = join(homedir(), "dev/vibe/ambient");

const RADIO_MIRRORS = [
  "https://de1.api.radio-browser.info",
  "https://nl1.api.radio-browser.info",
  "https://at1.api.radio-browser.info",
];

interface Track {
  title: string;
  url: string;
  source: "radio" | "youtube";
}

// --- 1. Parameterized MPV IPC & Daemon Management ---

function sendIpc(command: unknown[], socketPath = MUSIC_SOCKET, timeoutMs = 1500): Promise<any> {
  return new Promise((resolve, reject) => {
    const reqId = Math.floor(Math.random() * 1_000_000);
    const client = createConnection(socketPath);
    let buffer = "";

    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error("IPC timeout"));
    }, timeoutMs);

    client.on("connect", () => {
      client.write(JSON.stringify({ command, request_id: reqId }) + "\n");
    });

    client.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.request_id === reqId) {
            clearTimeout(timer);
            client.end();
            if (msg.error && msg.error !== "success") {
              reject(new Error(msg.error));
            } else {
              resolve(msg.data);
            }
          }
        } catch {}
      }
    });

    client.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function isDaemonAlive(socketPath = MUSIC_SOCKET): Promise<boolean> {
  if (!existsSync(socketPath)) return false;
  try {
    await sendIpc(["get_property", "pid"], socketPath, 300);
    return true;
  } catch {
    return false;
  }
}

async function ensureDaemon(socketPath = MUSIC_SOCKET, extraArgs: string[] = []): Promise<void> {
  if (await isDaemonAlive(socketPath)) return;

  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch {}
  }

  const baseArgs = [
    "--no-video",
    "--idle=yes",
    "--really-quiet",
    `--input-ipc-server=${socketPath}`,
    ...extraArgs,
  ];

  const proc = spawn("mpv", baseArgs, { detached: true, stdio: "ignore" });
  proc.unref();

  for (let i = 0; i < 20; i++) {
    await Bun.sleep(100);
    if (await isDaemonAlive(socketPath)) return;
  }
  throw new Error(`Failed to start mpv daemon on ${socketPath}`);
}

// --- 2. Hybrid Music Resolver ---

async function resolveRadioBrowser(tag: string): Promise<Track[]> {
  const cleanTag = tag.toLowerCase().trim();
  for (const mirror of RADIO_MIRRORS) {
    try {
      const url = `${mirror}/json/stations/bytag/${encodeURIComponent(
        cleanTag
      )}?hidebroken=true&order=clickcount&reverse=true&limit=8`;
      const res = await fetch(url, {
        headers: { "User-Agent": "VibePlayer/1.0" },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) continue;

      const stations = (await res.json()) as any[];
      const healthy = stations
        .filter((s) => s.lastcheckok === 1 && s.url_resolved)
        .slice(0, 5)
        .map((s) => ({
          title: (s.name || cleanTag).trim(),
          url: s.url_resolved as string,
          source: "radio" as const,
        }));

      if (healthy.length > 0) return healthy;
    } catch {
      continue;
    }
  }
  return [];
}

async function resolveYouTube(query: string): Promise<Track[]> {
  const proc = Bun.spawn(
    ["yt-dlp", "--flat-playlist", "--dump-json", "--no-warnings", `ytsearch8:${query}`],
    { stdout: "pipe", stderr: "ignore" }
  );
  const output = await new Response(proc.stdout).text();
  await proc.exited;

  const entries = output
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((e) => e && e.id);

  const longOrLive = entries.filter(
    (e) => e.live_status === "is_live" || (typeof e.duration === "number" && e.duration >= 1200)
  );
  const selected = (longOrLive.length > 0 ? longOrLive : entries).slice(0, 5);

  return selected.map((e) => ({
    title: e.title || query,
    url: `https://www.youtube.com/watch?v=${e.id}`,
    source: "youtube" as const,
  }));
}

async function resolveTracks(rawQuery: string): Promise<Track[]> {
  const trimmed = rawQuery.trim();
  if (trimmed.startsWith("yt:")) return resolveYouTube(trimmed.slice(3).trim());
  if (trimmed.startsWith("radio:")) return resolveRadioBrowser(trimmed.slice(6).trim());

  if (trimmed.split(/\s+/).length <= 2) {
    const radioTracks = await resolveRadioBrowser(trimmed);
    if (radioTracks.length > 0) return radioTracks;
  }
  return resolveYouTube(trimmed);
}

// --- 3. Ambient Layer Controller ---

async function handleAmbient(name?: string) {
  if (!name || name === "off" || name === "stop") {
    if (await isDaemonAlive(AMBIENT_SOCKET)) {
      await sendIpc(["quit"], AMBIENT_SOCKET);
    }
    console.log("🔇 Ambient: Off");
    return;
  }

  if (!existsSync(AMBIENT_DIR)) {
    console.error(`Ambient directory not found: ${AMBIENT_DIR}`);
    process.exit(1);
  }

  const files = readdirSync(AMBIENT_DIR).filter((f) => /\.(ogg|mp3|wav|m4a|flac)$/i.test(f));
  const match = files.find((f) => parse(f).name.toLowerCase() === name.toLowerCase());

  if (!match) {
    console.error(`Ambient file "${name}" not found in ${AMBIENT_DIR}`);
    process.exit(1);
  }

  await ensureDaemon(AMBIENT_SOCKET, ["--loop-file=inf", "--volume=30"]);
  await sendIpc(["loadfile", join(AMBIENT_DIR, match), "replace"], AMBIENT_SOCKET);
  await sendIpc(["set_property", "pause", false], AMBIENT_SOCKET);
  console.log(`🌧 Ambient: ${parse(match).name}`);
}

async function handleAmbientVol(val?: string) {
  const level = Number(val);
  if (Number.isNaN(level) || level < 0 || level > 100) {
    console.error("Ambient volume must be between 0 and 100.");
    process.exit(1);
  }
  if (await isDaemonAlive(AMBIENT_SOCKET)) {
    await sendIpc(["set_property", "volume", level], AMBIENT_SOCKET);
    console.log(`🌧 Ambient Volume: ${level}%`);
  }
}

// --- 4. Music Playback & CLI ---

async function playQuery(query: string) {
  const tracks = await resolveTracks(query);
  if (tracks.length === 0) {
    console.error(`No working streams found for "${query}".`);
    process.exit(1);
  }

  await ensureDaemon(MUSIC_SOCKET, [
    "--volume=50",
    "--cache=yes",
    "--demuxer-max-bytes=32MiB",
    "--ytdl-format=bestaudio/best",
  ]);
  await sendIpc(["loadfile", tracks[0].url, "replace"], MUSIC_SOCKET);
  for (let i = 1; i < tracks.length; i++) {
    await sendIpc(["loadfile", tracks[i].url, "append"], MUSIC_SOCKET);
  }
  await sendIpc(["set_property", "pause", false], MUSIC_SOCKET);

  const badge = tracks[0].source === "radio" ? "📻 Radio" : "🎧 Stream";
  console.log(`${badge}: ${tracks[0].title} (+${tracks.length - 1} fallbacks queued)`);
}

async function printStatus() {
  if (!(await isDaemonAlive(MUSIC_SOCKET))) {
    console.log("⏹ Stopped");
    return;
  }
  try {
    const idle = await sendIpc(["get_property", "idle-active"], MUSIC_SOCKET);
    if (idle) {
      console.log("⏹ Idle");
      return;
    }
    const paused = await sendIpc(["get_property", "pause"], MUSIC_SOCKET);
    const title = (await sendIpc(["get_property", "media-title"], MUSIC_SOCKET).catch(() => "Unknown")) as string;
    const vol = Math.round((await sendIpc(["get_property", "volume"], MUSIC_SOCKET).catch(() => 50)) as number);
    console.log(`${paused ? "⏸" : "▶"} ${title} (${vol}%)`);
  } catch {
    console.log("⏹ Stopped");
  }
}

async function main() {
  const [cmd, ...rest] = Bun.argv.slice(2);
  if (!cmd) {
    console.log("Usage: vibe <query> | pause | next | vol <0-100> | ambient <name|off> | ambient-vol <0-100> | status | stop");
    process.exit(0);
  }

  switch (cmd) {
    case "play":
      await playQuery(rest.join(" "));
      break;
    case "pause":
    case "toggle":
      if (await isDaemonAlive(MUSIC_SOCKET)) {
        await sendIpc(["cycle", "pause"], MUSIC_SOCKET);
        await printStatus();
      } else {
        console.log("⏹ Nothing playing");
      }
      break;
    case "next":
    case "skip":
      if (await isDaemonAlive(MUSIC_SOCKET)) {
        await sendIpc(["playlist-next", "weak"], MUSIC_SOCKET);
        await Bun.sleep(400);
        await printStatus();
      } else {
        console.log("⏹ Nothing playing");
      }
      break;
    case "vol":
    case "volume": {
      const level = Number(rest[0]);
      if (Number.isNaN(level) || level < 0 || level > 100) {
        console.error("Volume must be between 0 and 100.");
        process.exit(1);
      }
      if (await isDaemonAlive(MUSIC_SOCKET)) {
        await sendIpc(["set_property", "volume", level], MUSIC_SOCKET);
        console.log(`🔊 Volume: ${level}%`);
      }
      break;
    }
    case "ambient":
      await handleAmbient(rest[0]);
      break;
    case "ambient-vol":
      await handleAmbientVol(rest[0]);
      break;
    case "status":
      await printStatus();
      break;
    case "stop":
      if (await isDaemonAlive(MUSIC_SOCKET)) await sendIpc(["quit"], MUSIC_SOCKET);
      if (await isDaemonAlive(AMBIENT_SOCKET)) await sendIpc(["quit"], AMBIENT_SOCKET);
      console.log("⏹ Stopped");
      break;
    default:
      await playQuery([cmd, ...rest].join(" "));
      break;
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});