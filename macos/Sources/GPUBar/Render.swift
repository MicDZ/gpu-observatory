import AppKit
import SwiftUI

/// Developer aid for documentation screenshots against the synthetic demo:
///   GPUBar --render OUTDIR --server http://127.0.0.1:8790 --token gvt_demo
/// Writes the menu bar item (light/dark) and the popover tabs as PNGs, then exits.
/// Nothing is saved to the Keychain or user defaults.
@MainActor
enum Render {
    static func run(_ args: [String]) async {
        func value(_ flag: String) -> String? { args.firstIndex(of: flag).flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } }
        guard let out = value("--render"), let server = value("--server"), let token = value("--token") else {
            print("usage: GPUBar --render OUTDIR --server URL --token TOKEN"); exit(2)
        }
        let store = Store(ephemeralServer: server, token: token)
        await store.refresh(jobs: true)
        if let e = store.error { print("error:", e); exit(1) }
        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)

        for (name, appearanceName) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            let appearance = NSAppearance(named: appearanceName)!
            for mode in [MenuText.free, .utilization, .power] {
                store.menuText = mode
                let image = StatusRenderer.image(store: store) { appearance }
                let canvas = NSImage(size: NSSize(width: image.size.width + 16, height: 24))
                canvas.lockFocus()
                (name == "dark" ? NSColor(white: 0.16, alpha: 1) : NSColor(white: 0.93, alpha: 1)).setFill()
                NSRect(origin: .zero, size: canvas.size).fill()
                image.draw(at: NSPoint(x: 8, y: 1), from: .zero, operation: .sourceOver, fraction: 1)
                canvas.unlockFocus()
                save(canvas, scale: 3, to: "\(out)/menubar-\(mode.rawValue)-\(name).png")
            }
        }
        store.menuText = .free

        let firstJobGPU = store.snapshot?.hosts.first(where: { !$0.jobs.isEmpty }).flatMap { h in h.jobs.first?.gpus.first.map { h.id + "#" + String($0) } }
        let firstJob = store.running.first?.id
        let shots: [(String, String, Set<String>)] = [
            ("popover-gpu", "gpu", []),
            ("popover-gpu-expanded", "gpu", Set([firstJobGPU].compactMap { $0 })),
            ("popover-jobs", "jobs", Set([firstJob].compactMap { $0 })),
        ]
        for (file, tab, expanded) in shots {
            UserDefaults.standard.set(tab, forKey: "tab")
            let view = PreviewHost(store: store, expanded: expanded)
            snapshotView(view, to: "\(out)/\(file).png")
        }
        snapshotView(LoginView(store: store).frame(width: 420), to: "\(out)/login.png")
        snapshotView(SettingsView(store: store), to: "\(out)/settings.png")
        print("rendered to", out)
        exit(0)
    }

    private static func snapshotView<V: View>(_ view: V, to path: String) {
        let host = NSHostingView(rootView: view.environment(\.colorScheme, .dark).background(Color(nsColor: .windowBackgroundColor)))
        host.appearance = NSAppearance(named: .darkAqua)
        let size = host.fittingSize
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        host.layoutSubtreeIfNeeded()
        let final = NSRect(origin: .zero, size: host.fittingSize)
        host.frame = final
        guard let rep = host.bitmapImageRepForCachingDisplay(in: final) else { return }
        host.cacheDisplay(in: final, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }

    private static func save(_ image: NSImage, scale: CGFloat, to path: String) {
        let size = NSSize(width: image.size.width * scale, height: image.size.height * scale)
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8,
                                   samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        rep.size = image.size
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(origin: .zero, size: image.size))
        NSGraphicsContext.restoreGraphicsState()
        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}

/// The popover with a preset expansion state.
private struct PreviewHost: View {
    var store: Store
    @State var expanded: Set<String>
    var body: some View { PopoverView(store: store, initialExpanded: expanded) }
}
