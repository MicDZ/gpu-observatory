import AppKit
import SwiftUI

@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    static func main() {
        let app = NSApplication.shared
        if CommandLine.arguments.contains("--render") {
            app.setActivationPolicy(.prohibited)
            Task { @MainActor in await Render.run(CommandLine.arguments) }
            app.run()
            return
        }
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)   // menu bar only, no Dock icon
        app.run()
    }

    let store = Store()
    private var item: NSStatusItem!
    private let popover = NSPopover()
    private var settings: NSWindow?
    private var monitor: Any?

    func applicationDidFinishLaunching(_ note: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.target = self
        item.button?.action = #selector(toggle)
        item.button?.setAccessibilityLabel("GPU Observatory")

        let host = NSHostingController(rootView: PopoverView(store: store))
        host.sizingOptions = [.preferredContentSize]
        popover.contentViewController = host
        popover.behavior = .transient
        popover.animates = false
        popover.delegate = self

        Actions.openSettings = { [weak self] in self?.showSettings() }
        Actions.openDashboard = { [weak self] in
            guard let self, let url = try? API.normalize(self.store.server) else { return }
            NSWorkspace.shared.open(url); self.popover.performClose(nil)
        }
        Actions.close = { [weak self] in self?.popover.performClose(nil) }

        store.onChange = { [weak self] in self?.redraw() }
        redraw()
        store.start()
        if !store.signedIn { DispatchQueue.main.async { self.toggle() } }

        // Redraw when the menu bar switches between light and dark.
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("AppleInterfaceThemeChangedNotification"), object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.redraw() }
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.store.refresh(jobs: true) }
        }
    }

    private func redraw() {
        guard let button = item?.button else { return }
        button.image = StatusRenderer.image(store: store) { [weak button] in button?.effectiveAppearance ?? NSAppearance.currentDrawing() }
        button.imagePosition = .imageOnly
        let fleet = store.fleet
        button.toolTip = store.signedIn ? "GPU Observatory — \(fleet.free)/\(fleet.gpus) \(L("空闲"))" + (store.alerts.isEmpty ? "" : "\n" + store.alerts.joined(separator: "\n")) : "GPU Observatory"
    }

    @objc private func toggle() {
        guard let button = item.button else { return }
        if popover.isShown { popover.performClose(nil); return }
        store.popoverOpen = true
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        popover.contentViewController?.view.window?.makeKey()
        NSApp.activate(ignoringOtherApps: true)
    }

    func popoverDidClose(_ notification: Notification) { store.popoverOpen = false }

    private func showSettings() {
        popover.performClose(nil)
        if settings == nil {
            let w = NSWindow(contentViewController: NSHostingController(rootView: SettingsView(store: store)))
            w.title = "GPU Observatory"
            w.styleMask = [.titled, .closable]
            w.isReleasedWhenClosed = false
            settings = w
        }
        settings?.center()
        settings?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}
