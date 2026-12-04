# Vibe

A lightweight, zero-bloat lofi and production music player for macOS. Built to replace RAM-heavy browser tabs and fragile terminal aliases with a hybrid self-healing stream resolver, an independent local ambient noise mixer, Raycast Script Commands, and a native SwiftUI menu bar app (`VibeBar`).

---

## Architecture

Vibe decouples audio discovery, playback, and UI into three minimal layers:

1. **Audio Daemons (`mpv` + Unix IPC Sockets)**
   - **Music Daemon:** Detached headless `mpv` (`--no-video --idle=yes`) controlled via `/tmp/vibe-mpv.sock` using `request_id`-matched JSON IPC.
   - **Ambient Daemon:** Independent headless `mpv` (`--loop-file=inf`) controlled via `/tmp/vibe-ambient.sock` for layering local rain, vinyl, or noise loops at an independent volume.
2. **Hybrid Resolver (`vibe` CLI — Compiled Bun Binary)**
   - **Fast Path (1–2 words or `radio:` prefix):** Queries the [Radio Browser API](https://api.radio-browser.info/) across multiple mirrors (`de1`, `nl1`, `at1`), filtering for `lastcheckok=1` and sorting by `clickcount` for instant, dead-link-free raw audio streams.
   - **Deep Path (Descriptive prompts or `yt:` prefix):** Runs `yt-dlp --flat-playlist --dump-json` to pull metadata in under a second, filters for live channels or mixes $\ge 20$ minutes, and queues standard YouTube watch URLs directly into `mpv`'s `ytdl_hook` (resolving streams lazily so queued fallbacks never expire).
3. **Thin UI Layer**
   - **Raycast Script Commands:** 0 MB idle RAM, global hotkey-driven search and playback.
   - **`VibeBar.app`:** Native SwiftUI `MenuBarExtra` (~15 MB RAM, `LSUIElement = true`, no Dock icon) displaying live stream status, quick search, transport controls, music volume, and an auto-discovering ambient layer mixer.

---

## Repository Structure

```text
~/dev/vibe/
├── vibe.ts              # Core CLI, IPC controller, hybrid resolver & ambient manager
├── VibeBar.swift        # Native macOS SwiftUI Menu Bar app
├── install.sh           # Idempotent build & deployment script
├── raycast/             # Raycast Script Commands
│   ├── vibe-play.sh     # Search & play by description
│   ├── vibe-toggle.sh   # Play / Pause toggle
│   ├── vibe-next.sh     # Skip to next fallback stream
│   └── vibe-stop.sh     # Kill both mpv daemons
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
     | **Vibe: Stop** | *(None — use Raycast search)* | Kill both `mpv` daemons cleanly |

4. **Auto-Launch `VibeBar` on Boot:**
   - Open **System Settings → General → Login Items & Extensions**.
   - Under **Open at Login**, click **`+`** → press `⌘ + ⇧ + G` → select `~/Applications/VibeBar.app`.

---

## CLI Usage

### Music Playback
```bash
vibe lofi                        # Fast path: Radio Browser API (1–2 words)
vibe rainy cyberpunk jazz        # Deep path: yt-dlp search