# Vibe

A lightweight, zero-bloat lofi and production music player for macOS. Built to replace RAM-heavy browser tabs and fragile terminal aliases with a hybrid self-healing stream resolver, a multi-track local ambient mixer, 1-click scenes, stream favorites, Raycast Script Commands, and a native SwiftUI menu bar app (`VibeBar`).

---

## Architecture

Vibe decouples audio discovery, playback, and UI into three minimal layers:

1. **Audio Daemons (`mpv` + Unix IPC Sockets)**
   - **Music Daemon:** Detached headless `mpv` (`--no-video --idle=yes`) controlled via `/tmp/vibe-mpv.sock` using `request_id`-matched JSON IPC.
   - **Multi-Ambient Daemons:** Independent per-track headless `mpv` instances (`--loop-file=inf`) controlled via `/tmp/vibe-ambient-<name>.sock`. Stack multiple local loops simultaneously at independent volumes; inactive tracks use 0% CPU and 0 MB RAM.
2. **Hybrid Resolver (`vibe` CLI — Compiled Bun Binary)**
   - **Fast Path (1–2 words or `radio:` prefix):** Queries the [Radio Browser API](https://api.radio-browser.info/) across multiple mirrors (`de1`, `nl1`, `at1`), filtering for `lastcheckok=1` and sorting by `clickcount` for instant, dead-link-free raw audio streams.
   - **Deep Path (Descriptive prompts or `yt:` prefix):** Runs `yt-dlp --flat-playlist --dump-json` to pull metadata in under a second, filters for live channels or mixes ≥ 20 minutes, and queues standard YouTube watch URLs directly into `mpv`'s `ytdl_hook` (resolving streams lazily so queued fallbacks never expire).
3. **Thin UI Layer**
   - **Raycast Script Commands:** 0 MB idle RAM, global hotkey-driven search and playback.
   - **`VibeBar.app`:** Native SwiftUI `MenuBarExtra` (~15 MB RAM, `LSUIElement = true`, no Dock icon) with live JSON state sync (`vibe status --json`), quick search, transport controls, 1-click Scenes, Favorites menu, and a scrollable multi-ambient mixer.

---

## Repository Structure

```text
~/dev/vibe/
├── vibe.ts              # Core CLI, IPC controller, hybrid resolver, scenes, favs & ambient mixer
├── VibeBar.swift        # Native macOS SwiftUI Menu Bar app
├── install.sh           # Idempotent build & deployment script
├── scenes.json          # 1-click preset combinations (music query + volume + ambient stack)
├── favorites.json       # Saved stream titles and URLs (auto-created on first `vibe fav`)
├── raycast/             # Raycast Script Commands
│   ├── vibe-play.sh     # Search & play by description
│   ├── vibe-toggle.sh   # Play / Pause toggle
│   ├── vibe-next.sh     # Skip to next fallback stream
│   └── vibe-stop.sh     # Kill music and all ambient daemons
└── ambient/             # Local looping audio files (.mp3, .ogg, .wav, .m4a, .flac)
```

---

## Prerequisites

Install required CLI dependencies via Homebrew:

```bash
brew install mpv yt-dlp ffmpeg oven-sh/bun/bun
```

Ensure Xcode Command Line Tools (`swiftc`) are installed:

```bash
xcode-select --install
```

---

## Quick Install (New Mac Deployment)

1. **Clone and compile:**
   ```bash
   git clone git@github.com:davidringram/vibe.git ~/dev/vibe
   ~/dev/vibe/install.sh
   ```
   *What `install.sh` does:* Verifies dependencies, compiles `vibe.ts` to `~/.local/bin/vibe`, compiles `VibeBar.swift` into `~/Applications/VibeBar.app` with `Info.plist`, makes Raycast scripts executable, and launches `VibeBar`.

2. **Ensure `~/.local/bin` is in your `$PATH`:**
   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   source ~/.zshrc
   ```

3. **Connect Raycast Script Commands:**
   - Open Raycast Settings (`⌘ + ,`) → **Script Commands** (or press `⌘ + F` and search `Script Commands`).
   - Click **Add Script Directory** → press `⌘ + ⇧ + G` → paste `~/dev/vibe/raycast` → click **Open**.
   - Assign hotkeys via **Shortcuts** (or Root Search → `⌘ + K` → **Configure Command**):
     | Command | Recommended Hotkey | Purpose |
     | :--- | :--- | :--- |
     | **Vibe: Play** | `⌥ + M` | Search/play any genre or mood |
     | **Vibe: Play / Pause** | `⌥ + ⇧ + M` | Instant mute/resume |
     | **Vibe: Next Stream** | `⌥ + N` | Skip to next fallback stream |
     | **Vibe: Stop** | *(None — use Raycast search)* | Kill music & all ambient daemons |

4. **Auto-Launch `VibeBar` on Boot:**
   - Open **System Settings → General → Login Items & Extensions**.
   - Under **Open at Login**, click **`+`** → press `⌘ + ⇧ + G` → select `~/Applications/VibeBar.app`.

---

## CLI Usage

### Music Playback
```bash
vibe lofi                        # Fast path: Radio Browser API (1–2 words)
vibe rainy cyberpunk jazz        # Deep path: yt-dlp search + 4 fallbacks queued
vibe "lofi & chill"              # Use quotes if query contains &, ', ?, *, or ()
vibe "yt:lofi girl"              # Force YouTube resolver
vibe "radio:synthwave"           # Force Radio Browser resolver
```
*(Note: Use quotes if your search starts with a reserved command like `stop`, `pause`, `next`, `vol`, `status`, `ambient`, `scene`, or `fav`.)*

### Transport & Status
```bash
vibe pause                       # Toggle play/pause (alias: toggle)
vibe next                        # Skip to next fallback stream (alias: skip)
vibe vol 60                      # Set music volume 0–100 (alias: volume)
vibe status                      # Print current playback state, title & volume
vibe status --json               # Output machine-readable JSON state (used by VibeBar)
vibe stop                        # Quit music and all active ambient mpv daemons
```

### Multi-Ambient Mixer
```bash
vibe ambient rain on             # Start looping ~/dev/vibe/ambient/rain.mp3
vibe ambient vinyl on            # Layer vinyl simultaneously alongside rain
vibe ambient-vol rain 40         # Set rain volume independently (0–100)
vibe ambient rain off            # Stop only the rain layer
vibe ambient off                 # Stop all active ambient layers
```

### 1-Click Scenes (`scenes.json`)
```bash
vibe scene list                  # List available scene names
vibe scene deepwork              # Launch music + volume + stacked ambient layers
vibe scene cozy                  # Launch lofi + fireplace + vinyl
```

### Stream Favorites (`favorites.json`)
```bash
vibe fav                         # Save currently playing stream title & URL
vibe fav list                    # List saved favorites with index numbers
vibe fav play 1                  # Replay favorite #1 (also accepts partial title or URL)
```

---

## Managing Ambient Loops & Scenes

### Adding New Ambient Loops
`VibeBar` dynamically scans `~/dev/vibe/ambient/` for `.mp3`, `.ogg`, `.wav`, `.m4a`, and `.flac` files. Drop any new file into the folder and click **Refresh** in `VibeBar`—no recompiling required.

Slice a clean 2-minute loop directly from YouTube (skips the first 30 seconds to avoid intros):
```bash
yt-dlp -f bestaudio -x --audio-format mp3 \
  --download-sections "*0:30-2:30" \
  --no-playlist --quiet --no-warnings \
  -o "$HOME/dev/vibe/ambient/<name>.%(ext)s" \
  "ytsearch1:<sound description> no music"
```

Generate synthetic noise locally via `ffmpeg`:
```bash
ffmpeg -f lavfi -i "anoisesrc=color=brown:duration=30:amplitude=0.15" -c:a libopus ~/dev/vibe/ambient/brown.ogg
```

### Adding Custom Scenes
Edit `~/dev/vibe/scenes.json` and click **Refresh** in `VibeBar`:
```json
{
  "nightdrive": {
    "query": "synthwave night drive",
    "volume": 55,
    "ambients": {
      "city": 25,
      "rain": 30
    }
  }
}
```

---

## Maintenance & Rebuilding

### YouTube Resolver Maintenance
Radio Browser streams are self-healing, but YouTube periodically updates its frontend. If descriptive searches stop resolving, update `yt-dlp`:
```bash
brew upgrade yt-dlp
```

### Rebuilding After Code Edits
Any time you edit `vibe.ts` or `VibeBar.swift`, run:
```bash
~/dev/vibe/install.sh
```
This recompiles both binaries, kills the old `VibeBar` process, and relaunches the updated app.

---

## Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `command not found: vibe` | `~/.local/bin` missing from `$PATH` or shell not reloaded | Add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` and run `source ~/.zshrc` (or `rehash`). \vert{} \vert{} `yt-dlp` saves `.webm` instead of `.mp3` \vert{} `ffmpeg` is missing or not in `$PATH` | Run `brew install ffmpeg`, delete the `.webm`, and re-run the `yt-dlp` command. |
| `swiftc` error: `'main' attribute cannot be used...` | Single-file `swiftc` defaults to script mode | Always compile with `-parse-as-library` (handled automatically by `install.sh`). |
| Player hangs or won't respond to commands | Stale Unix socket left after a hard crash | Run `pkill -f vibe-; rm -f /tmp/vibe-*.sock` and trigger `vibe` again. |
| Raycast can't find `vibe` or `mpv` | Non-interactive shells omit Homebrew paths | Ensure all scripts in `raycast/` retain `export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"`. |