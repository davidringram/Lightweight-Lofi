// ~/dev/vibe/vibe.ts
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse } from "node:path";

const BASE_DIR = join(homedir(), "dev/vibe");
const AMBIENT_DIR = join(BASE_DIR, "ambient");
const SCENES_FILE = join(BASE_DIR, "scenes.json");
const FAVS_FILE = join(BASE_DIR, "favorites.json");

const MUSIC_SOCKET = "/tmp/vibe-mpv.sock";
const AMBIENT_PREFIX = "vibe-ambient-";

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

interface Scene {
  query?: string;
  volume?: number;
  ambients?: Record<string, number>;
}

interface Favorite {
  title: string;
  url: string;
}

const ambientSocket = (name: string) => `/tmp/${AMBIENT_PREFIX}${name.toLowerCase()}.sock`;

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

async function getActiveAmbients(): Promise<Record<string, number>> {
  const active: Record<string, number> = {};
  const files = readdirSync("/tmp").filter(
    (f) => f.startsWith(AMBIENT_PREFIX) && f.endsWith(".sock")
  );

  for (const file of files) {
    const name = file.slice(AMBIENT_PREFIX.length, -5);
    const sock = join("/tmp", file);
    if (await isDaemonAlive(sock)) {
      const vol = Math.round((await sendIpc(["get_property", "volume"], sock).catch(() => 30)) as number);
      active[name] = vol;
    } else {
      try {
        unlinkSync(sock);
      } catch {}
    }
  }
  return active;
}

async function stopAllAmbients() {
  const active = await getActiveAmbients();
  for (const name of Object.keys(active)) {
    try {
      await sendIpc(["quit"], ambientSocket(name));
    } catch {}
  }
  // Safety net: kill any orphaned ambient mpv processes and remove stale sockets
  Bun.spawnSync(["pkill", "-f", `/tmp/${AMBIENT_PREFIX}`]);
  for (const file of readdirSync("/tmp").filter((f) => f.startsWith(AMBIENT_PREFIX) && f.endsWith(".sock"))) {
    try {
      unlinkSync(join("/tmp", file));
    } catch {}
  }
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
        headers: { "User-Agent": "VibePlayer/2.0" },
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

// --- 3. Multi-Ambient Controller ---

async function handleAmbient(name?: string, action?: string, volume = 30) {
  if (!name || name === "off" || name === "stop") {
    await stopAllAmbients();
    console.log("🔇 All ambient layers off");
    return;
  }

  const sock = ambientSocket(name);
  if (action === "off" || action === "stop") {
    if (await isDaemonAlive(sock)) {
      await sendIpc(["quit"], sock);
    }
    console.log(`🔇 Ambient ${name}: Off`);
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

  await ensureDaemon(sock, ["--loop-file=inf", `--volume=${volume}`]);
  await sendIpc(["loadfile", join(AMBIENT_DIR, match), "replace"], sock);
  await sendIpc(["set_property", "volume", volume], sock);
  await sendIpc(["set_property", "pause", false], sock);
  console.log(`🌧 Ambient ${parse(match).name}: On (${volume}%)`);
}

async function handleAmbientVol(name?: string, val?: string) {
  if (!name || !val) {
    console.error("Usage: vibe ambient-vol <name> <0-100>");
    process.exit(1);
  }
  const level = Number(val);
  if (Number.isNaN(level) || level < 0 || level > 100) {
    console.error("Ambient volume must be between 0 and 100.");
    process.exit(1);
  }
  const sock = ambientSocket(name);
  if (await isDaemonAlive(sock)) {
    await sendIpc(["set_property", "volume", level], sock);
    console.log(`🌧 Ambient ${name}: ${level}%`);
  }
}

// --- 4. Scenes & Favorites ---

function loadJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function handleScene(name?: string) {
  const scenes = loadJson<Record<string, Scene>>(SCENES_FILE, {});
  if (!name || name === "list") {
    const keys = Object.keys(scenes);
    console.log(keys.length ? keys.join(", ") : "No scenes defined in scenes.json");
    return;
  }

  const scene = scenes[name];
  if (!scene) {
    console.error(`Scene "${name}" not found in ${SCENES_FILE}`);
    process.exit(1);
  }

  await stopAllAmbients();
  if (scene.query) {
    await playQuery(scene.query, scene.volume ?? 50);
  }
  if (scene.ambients) {
    for (const [track, vol] of Object.entries(scene.ambients)) {
      await handleAmbient(track, "on", vol);
    }
  }
  console.log(`🎬 Scene loaded: ${name}`);
}

async function handleFav(sub?: string, target?: string) {
  const favs = loadJson<Favorite[]>(FAVS_FILE, []);

  if (sub === "list") {
    if (favs.length === 0) {
      console.log("No favorites saved yet.");
      return;
    }
    favs.forEach((f, i) => console.log(`${i + 1}. ${f.title}`));
    return;
  }

  if (sub === "play" && target) {
    const idx = Number(target) - 1;
    const match =
      !Number.isNaN(idx) && favs[idx]
        ? favs[idx]
        : favs.find((f) => f.url === target || f.title.toLowerCase().includes(target.toLowerCase()));

    if (!match) {
      console.error(`Favorite "${target}" not found.`);
      process.exit(1);
    }
    await playDirectUrl(match.url, match.title);
    return;
  }

  // Default: Save current playing stream
  if (!(await isDaemonAlive(MUSIC_SOCKET))) {
    console.error("Nothing playing to favorite.");
    process.exit(1);
  }

  const title = ((await sendIpc(["get_property", "media-title"], MUSIC_SOCKET).catch(() => "Untitled")) as string).trim();
  const url = (await sendIpc(["get_property", "path"], MUSIC_SOCKET).catch(() => "")) as string;

  if (!url) {
    console.error("Could not read current stream URL.");
    process.exit(1);
  }

  if (favs.some((f) => f.url === url)) {
    console.log(`★ Already in favorites: ${title}`);
    return;
  }

  favs.unshift({ title, url });
  writeFileSync(FAVS_FILE, JSON.stringify(favs, null, 2));
  console.log(`★ Saved favorite: ${title}`);
}

// --- 5. Music Playback & Status ---

async function playDirectUrl(url: string, title?: string, volume = 50) {
  await ensureDaemon(MUSIC_SOCKET, [
    `--volume=${volume}`,
    "--cache=yes",
    "--demuxer-max-bytes=32MiB",
    "--ytdl-format=bestaudio/best",
  ]);
  await sendIpc(["loadfile", url, "replace"], MUSIC_SOCKET);
  await sendIpc(["set_property", "volume", volume], MUSIC_SOCKET);
  await sendIpc(["set_property", "pause", false], MUSIC_SOCKET);
  console.log(`★ Playing: ${title || url}`);
}

async function playQuery(query: string, volume = 50) {
  const tracks = await resolveTracks(query);
  if (tracks.length === 0) {
    console.error(`No working streams found for "${query}".`);
    process.exit(1);
  }

  await ensureDaemon(MUSIC_SOCKET, [
    `--volume=${volume}`,
    "--cache=yes",
    "--demuxer-max-bytes=32MiB",
    "--ytdl-format=bestaudio/best",
  ]);
  await sendIpc(["loadfile", tracks[0].url, "replace"], MUSIC_SOCKET);
  for (let i = 1; i < tracks.length; i++) {
    await sendIpc(["loadfile", tracks[i].url, "append"], MUSIC_SOCKET);
  }
  await sendIpc(["set_property", "volume", volume], MUSIC_SOCKET);
  await sendIpc(["set_property", "pause", false], MUSIC_SOCKET);

  const badge = tracks[0].source === "radio" ? "📻 Radio" : "🎧 Stream";
  console.log(`${badge}: ${tracks[0].title} (+${tracks.length - 1} fallbacks queued)`);
}

async function printStatus(asJson = false) {
  const ambients = await getActiveAmbients();
  const alive = await isDaemonAlive(MUSIC_SOCKET);

  let playing = false;
  let paused = false;
  let title = "Stopped";
  let url = "";
  let volume = 50;

  if (alive) {
    try {
      const idle = await sendIpc(["get_property", "idle-active"], MUSIC_SOCKET);
      if (!idle) {
        paused = Boolean(await sendIpc(["get_property", "pause"], MUSIC_SOCKET));
        playing = !paused;
        title = ((await sendIpc(["get_property", "media-title"], MUSIC_SOCKET).catch(() => "Unknown")) as string).trim();
        url = (await sendIpc(["get_property", "path"], MUSIC_SOCKET).catch(() => "")) as string;
        volume = Math.round((await sendIpc(["get_property", "volume"], MUSIC_SOCKET).catch(() => 50)) as number);
      }
    } catch {}
  }

  if (asJson) {
    console.log(JSON.stringify({ playing, paused, title, url, volume, ambients }));
    return;
  }

  const ambientNames = Object.keys(ambients);
if (!alive || title === "Stopped") {
  if (ambientNames.length > 0) {
    console.log(`🌧 Ambient only: ${ambientNames.join(", ")}`);
  } else {
    console.log("⏹ Stopped");
  }
} else {
  const ambSuffix = ambientNames.length > 0 ? ` + ${ambientNames.join(", ")}` : "";
  console.log(`${paused ? "⏸" : "▶"} ${title} (${volume}%)${ambSuffix}`);
}
}

async function main() {
  const [cmd, ...rest] = Bun.argv.slice(2);
  if (!cmd) {
    console.log(
      "Usage: vibe <query> | pause | next | vol <0-100> | ambient <name> [on|off] | ambient-vol <name> <0-100> | scene <name> | fav [list|play <n>] | status [--json] | stop"
    );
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
      await handleAmbient(rest[0], rest[1]);
      break;
    case "ambient-vol":
      await handleAmbientVol(rest[0], rest[1]);
      break;
    case "scene":
      await handleScene(rest[0]);
      break;
    case "fav":
      await handleFav(rest[0], rest.slice(1).join(" "));
      break;
    case "status":
      await printStatus(rest.includes("--json"));
      break;
    case "stop":
      if (await isDaemonAlive(MUSIC_SOCKET)) await sendIpc(["quit"], MUSIC_SOCKET);
      await stopAllAmbients();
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