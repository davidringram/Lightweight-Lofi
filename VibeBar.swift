import SwiftUI

@main
struct VibeBarApp: App {
    @StateObject private var controller = VibeController()

    var body: some Scene {
        MenuBarExtra("Vibe", systemImage: controller.isPlaying ? "headphones.circle.fill" : "headphones") {
            VStack(alignment: .leading, spacing: 12) {
                // Status Header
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

                // Transport Controls
                HStack(spacing: 8) {
                    Button(action: { controller.runAsync(["pause"]) }) {
                        Label("Play/Pause", systemImage: "playpause.fill")
                            .frame(maxWidth: .infinity)
                    }
                    Button(action: { controller.runAsync(["next"]) }) {
                        Label("Next", systemImage: "forward.fill")
                            .frame(maxWidth: .infinity)
                    }
                    Button(action: {
                        controller.activeAmbient = "off"
                        controller.runAsync(["stop"])
                    }) {
                        Image(systemName: "stop.fill")
                    }
                }

                // Music Volume
                HStack(spacing: 8) {
                    Image(systemName: "speaker.wave.2.fill").foregroundColor(.secondary).frame(width: 16)
                    Slider(value: $controller.volume, in: 0...100, step: 5) { editing in
                        if !editing {
                            controller.runAsync(["vol", "\(Int(controller.volume))"], updateStatus: false)
                        }
                    }
                    Text("\(Int(controller.volume))%")
                        .font(.caption.monospacedDigit())
                        .frame(width: 34, alignment: .trailing)
                }

                Divider()

                // Ambient Layer Section
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Ambient Layer")
                            .font(.caption.weight(.semibold))
                            .foregroundColor(.secondary)
                        Spacer()
                        Picker("", selection: $controller.activeAmbient) {
                            Text("Off").tag("off")
                            ForEach(controller.ambientTracks, id: \.self) { track in
                                Text(track.capitalized).tag(track)
                            }
                        }
                        .labelsHidden()
                        .frame(width: 120)
                        .onChange(of: controller.activeAmbient) { _, newValue in
                            controller.runAsync(["ambient", newValue], updateStatus: false)
                        }
                    }

                    if controller.activeAmbient != "off" {
                        HStack(spacing: 8) {
                            Image(systemName: "cloud.rain.fill").foregroundColor(.secondary).frame(width: 16)
                            Slider(value: $controller.ambientVolume, in: 0...100, step: 5) { editing in
                                if !editing {
                                    controller.runAsync(["ambient-vol", "\(Int(controller.ambientVolume))"], updateStatus: false)
                                }
                            }
                            Text("\(Int(controller.ambientVolume))%")
                                .font(.caption.monospacedDigit())
                                .frame(width: 34, alignment: .trailing)
                        }
                    }
                }

                Divider()

                // Footer
                HStack {
                    Button("Refresh") {
                        controller.loadAmbientTracks()
                        controller.refreshStatus()
                    }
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
            .frame(width: 300)
            .onAppear {
                controller.loadAmbientTracks()
                controller.refreshStatus()
            }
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
    @Published var activeAmbient = "off"
    @Published var ambientVolume: Double = 30

    private let vibePath: String = {
        let localBin = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".local/bin/vibe").path
        return FileManager.default.fileExists(atPath: localBin) ? localBin : "/opt/homebrew/bin/vibe"
    }()

    func loadAmbientTracks() {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("dev/vibe/ambient")
        let validExts = Set(["ogg", "mp3", "wav", "m4a", "flac"])
        guard let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else {
            ambientTracks = []
            return
        }
        ambientTracks = files
            .filter { validExts.contains($0.pathExtension.lowercased()) }
            .map { $0.deletingPathExtension().lastPathComponent }
            .sorted()
    }

    func playQuery() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        isLoading = true
        statusText = "🔍 Finding \"\(q)\"..."
        runAsync([q])
        query = ""
    }

    func refreshStatus() {
        runAsync(["status"])
    }

    func runAsync(_ args: [String], updateStatus: Bool = true) {
        DispatchQueue.global(qos: .userInitiated).async {
            let output = self.execVibe(args)
            DispatchQueue.main.async {
                self.isLoading = false
                if updateStatus && !output.isEmpty {
                    self.statusText = output
                    self.isPlaying = output.hasPrefix("▶") || output.hasPrefix("📻") || output.hasPrefix("🎧")
                }
            }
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
            return "Error: \(error.localizedDescription)"
        }
    }
}