import SwiftUI

struct VibeState: Codable {
    let playing: Bool
    let paused: Bool
    let title: String
    let url: String
    let volume: Double
    let ambients: [String: Double]
}

struct FavoriteTrack: Codable, Identifiable {
    var id: String { url }
    let title: String
    let url: String
}

@main
struct VibeBarApp: App {
    @StateObject private var controller = VibeController()

    var body: some Scene {
        MenuBarExtra("Vibe", systemImage: controller.isPlaying ? "headphones.circle.fill" : "headphones") {
            VStack(alignment: .leading, spacing: 11) {
                // Live Status Header
                Text(controller.statusText)
                    .font(.system(.subheadline, design: .rounded).weight(.semibold))
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)

                // Quick Search Input
                HStack(spacing: 6) {
                    TextField("Type a vibe (e.g. rainy jazz)...", text: $controller.query)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { controller.playQuery() }

                    Button("Play") { controller.playQuery() }
                        .disabled(controller.query.trimmingCharacters(in: .whitespaces).isEmpty || controller.isLoading)
                }

                // Transport Controls + Favorite Star
                HStack(spacing: 6) {
                    Button(action: { controller.runAndSync(["pause"]) }) {
                        Label("Play/Pause", systemImage: "playpause.fill")
                            .frame(maxWidth: .infinity)
                    }
                    Button(action: { controller.runAndSync(["next"]) }) {
                        Image(systemName: "forward.fill")
                    }
                    Button(action: { controller.saveFavorite() }) {
                        Image(systemName: "star.fill")
                    }
                    .help("Save current stream to Favorites")
                    Button(action: { controller.runAndSync(["stop"]) }) {
                        Image(systemName: "stop.fill")
                    }
                }

                // Music Volume Slider (Live Synced)
                HStack(spacing: 8) {
                    Image(systemName: "speaker.wave.2.fill").foregroundColor(.secondary).frame(width: 16)
                    Slider(value: $controller.volume, in: 0...100, step: 5) { editing in
                        if !editing {
                            controller.runSilent(["vol", "\(Int(controller.volume))"])
                        }
                    }
                    Text("\(Int(controller.volume))%")
                        .font(.caption.monospacedDigit())
                        .frame(width: 34, alignment: .trailing)
                }

                // 1-Click Scenes
                if !controller.sceneNames.isEmpty {
                    Divider()
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Scenes")
                            .font(.caption.weight(.semibold))
                            .foregroundColor(.secondary)
                        HStack(spacing: 6) {
                            ForEach(controller.sceneNames, id: \.self) { scene in
                                Button(scene.capitalized) {
                                    controller.statusText = "🎬 Loading \(scene)..."
                                    controller.runAndSync(["scene", scene])
                                }
                                .controlSize(.small)
                                .frame(maxWidth: .infinity)
                            }
                        }
                    }
                }

                // Saved Favorites Menu
                if !controller.favorites.isEmpty {
                    Menu("★ Favorites (\(controller.favorites.count))") {
                        ForEach(controller.favorites) { fav in
                            Button(fav.title) {
                                controller.statusText = "★ Loading \(fav.title)..."
                                controller.runAndSync(["fav", "play", fav.url])
                            }
                        }
                    }
                    .controlSize(.small)
                }

                Divider()

                // Multi-Ambient Layer Mixer (Side-by-Side)
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Ambient Mixer")
                            .font(.caption.weight(.semibold))
                            .foregroundColor(.secondary)
                        Spacer()
                        if !controller.activeAmbients.isEmpty {
                            Button("All Off") {
                                controller.runAndSync(["ambient", "off"])
                            }
                            .buttonStyle(.borderless)
                            .font(.caption2)
                            .foregroundColor(.secondary)
                        }
                    }

                    ScrollView {
                        VStack(spacing: 6) {
                            ForEach(controller.ambientTracks, id: \.self) { track in
                                HStack(spacing: 8) {
                                    Toggle("", isOn: controller.toggleBinding(for: track))
                                        .labelsHidden()
                                        .toggleStyle(.switch)
                                        .controlSize(.mini)

                                    Text(track.capitalized)
                                        .font(.caption)
                                        .lineLimit(1)
                                        .frame(width: 72, alignment: .leading)

                                    if controller.activeAmbients[track] != nil {
                                        Slider(value: controller.volumeBinding(for: track), in: 0...100, step: 5) { editing in
                                            if !editing {
                                                let vol = Int(controller.activeAmbients[track] ?? 30)
                                                controller.runSilent(["ambient-vol", track, "\(vol)"])
                                            }
                                        }
                                        .controlSize(.mini)

                                        Text("\(Int(controller.activeAmbients[track] ?? 30))%")
                                            .font(.caption2.monospacedDigit())
                                            .foregroundColor(.secondary)
                                            .frame(width: 30, alignment: .trailing)
                                    } else {
                                        Spacer()
                                    }
                                }
                                .frame(height: 22)
                            }
                        }
                        .padding(.trailing, 4)
                    }
                    .frame(height: 160)
                }

                Divider()

                // Footer
                HStack {
                    Button("Refresh") { controller.syncAll() }
                        .buttonStyle(.borderless)
                        .font(.caption)
                    Spacer()
                    Button("Quit VibeBar") { NSApplication.shared.terminate(nil) }
                        .buttonStyle(.borderless)
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
            }
            .padding(14)
            .frame(width: 340)
            .onAppear { controller.syncAll() }
        }
        .menuBarExtraStyle(.window)
    }
}

final class VibeController: ObservableObject {
    @Published var statusText = "⏹ Stopped"
    @Published var query = ""
    @Published var volume: Double = 50
    @Published var isPlaying = false
    @Published var isLoading = false

    @Published var ambientTracks: [String] = []
    @Published var activeAmbients: [String: Double] = [:]
    @Published var sceneNames: [String] = []
    @Published var favorites: [FavoriteTrack] = []

    private let baseDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("dev/vibe")
    private let vibePath: String = {
        let localBin = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin/vibe").path
        return FileManager.default.fileExists(atPath: localBin) ? localBin : "/opt/homebrew/bin/vibe"
    }()

    func toggleBinding(for track: String) -> Binding<Bool> {
        Binding(
            get: { self.activeAmbients[track] != nil },
            set: { isOn in
                if isOn {
                    self.activeAmbients[track] = 30
                    self.runSilent(["ambient", track, "on"])
                } else {
                    self.activeAmbients.removeValue(forKey: track)
                    self.runSilent(["ambient", track, "off"])
                }
            }
        )
    }

    func volumeBinding(for track: String) -> Binding<Double> {
        Binding(
            get: { self.activeAmbients[track] ?? 30 },
            set: { self.activeAmbients[track] = $0 }
        )
    }

    func syncAll() {
        loadLocalFiles()
        refreshStatus()
    }

    func loadLocalFiles() {
        let ambDir = baseDir.appendingPathComponent("ambient")
        let validExts = Set(["ogg", "mp3", "wav", "m4a", "flac"])
        if let files = try? FileManager.default.contentsOfDirectory(at: ambDir, includingPropertiesForKeys: nil) {
            ambientTracks = files
                .filter { validExts.contains($0.pathExtension.lowercased()) }
                .map { $0.deletingPathExtension().lastPathComponent }
                .sorted()
        }

        let scenesUrl = baseDir.appendingPathComponent("scenes.json")
        if let data = try? Data(contentsOf: scenesUrl),
           let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            sceneNames = dict.keys.sorted()
        }

        let favsUrl = baseDir.appendingPathComponent("favorites.json")
        if let data = try? Data(contentsOf: favsUrl),
           let decoded = try? JSONDecoder().decode([FavoriteTrack].self, from: data) {
            favorites = decoded
        }
    }

    func playQuery() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        isLoading = true
        statusText = "🔍 Finding \"\(q)\"..."
        runAndSync([q])
        query = ""
    }

    func saveFavorite() {
        DispatchQueue.global(qos: .userInitiated).async {
            let out = self.execVibe(["fav"])
            DispatchQueue.main.async {
                if !out.isEmpty { self.statusText = out }
                self.loadLocalFiles()
            }
        }
    }

    func refreshStatus() {
        DispatchQueue.global(qos: .userInitiated).async {
            let out = self.execVibe(["status", "--json"])
            guard let data = out.data(using: .utf8),
                  let state = try? JSONDecoder().decode(VibeState.self, from: data) else {
                return
            }
            DispatchQueue.main.async {
                self.isLoading = false
                self.isPlaying = state.playing
                self.volume = state.volume
                self.activeAmbients = state.ambients
                if state.title == "Stopped" {
                    self.statusText = "⏹ Stopped"
                } else {
                    self.statusText = "\(state.paused ? "⏸" : "▶") \(state.title)"
                }
            }
        }
    }

    func runAndSync(_ args: [String]) {
        DispatchQueue.global(qos: .userInitiated).async {
            _ = self.execVibe(args)
            self.refreshStatus()
        }
    }

    func runSilent(_ args: [String]) {
        DispatchQueue.global(qos: .userInitiated).async {
            _ = self.execVibe(args)
        }
    }

    private func execVibe(_ args: [String]) -> String {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: vibePath)
        proc.arguments = args

        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:\(NSHomeDirectory())/.local/bin:" + (env["PATH"] ?? "")
        proc.environment = env

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe

        do {
            try proc.run()
            proc.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        } catch {
            return ""
        }
    }
}