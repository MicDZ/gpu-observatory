import AppKit

/// Draws the menu bar item: one tiny column per GPU, grouped by host, followed by one number.
///
///   ▮▮ ▯▮  ▮ ·   3
///
/// - Filled height = utilization. A busy GPU reads as a solid bar.
/// - Hollow outline = occupied (processes or VRAM in use) but idle.
/// - A low dot = free; the eye counts the gaps.
/// - GPUs at 85 °C or more are drawn in the hot colour.
/// - An orange dot in front means something needs attention (host just went offline,
///   training job lost, GPU overheating, hub unreachable).
/// All colours resolve against the menu bar's own appearance, so it works on light and dark bars.
enum StatusRenderer {
    static let height: CGFloat = 22
    static let barHeight: CGFloat = 14
    static let column: CGFloat = 4
    static let gap: CGFloat = 1.5
    static let hostGap: CGFloat = 4.5
    static let maxColumns = 32

    struct Column { var util: Double; var memory: Double; var free: Bool; var hot: Bool }

    @MainActor
    static func image(store: Store, appearance: @escaping () -> NSAppearance) -> NSImage {
        guard store.signedIn, let snap = store.snapshot else { return idle(error: store.signedIn && store.error != nil) }
        let fleet = store.fleet

        // Columns per online host; very large fleets collapse to one column per host.
        var groups: [[Column]] = snap.hosts.filter(\.online).map { h in
            h.gpus.map { g in
                Column(util: (g.utilization ?? 0) / 100, memory: g.memoryFraction, free: g.isFree, hot: (g.temperature ?? 0) >= 85)
            }
        }.filter { !$0.isEmpty }
        if groups.reduce(0, { $0 + $1.count }) > maxColumns {
            groups = [groups.map { cols in
                Column(util: cols.map(\.util).reduce(0, +) / Double(cols.count), memory: cols.map(\.memory).reduce(0, +) / Double(cols.count),
                       free: cols.allSatisfy(\.free), hot: cols.contains(where: \.hot))
            }]
        }

        let text: String? = {
            switch store.menuText {
            case .free: return fleet.gpus == 0 ? "—" : String(fleet.free)
            case .utilization: return fleet.gpus == 0 ? "—" : String(format: "%.0f%%", fleet.utilization)
            case .power: return fleet.power >= 1000 ? String(format: "%.1fkW", fleet.power / 1000) : String(format: "%.0fW", fleet.power)
            case .jobs: return "\(fleet.runningJobs)"
            case .none: return nil
            }
        }()
        let suffix: String? = store.menuText == .free ? (useChinese ? "空闲" : "free") : nil
        let alert = !store.alerts.isEmpty
        let showStrip = store.showStrip && !groups.isEmpty

        let font = NSFont.monospacedDigitSystemFont(ofSize: 12.5, weight: .medium)
        let small = NSFont.systemFont(ofSize: 10, weight: .regular)
        // Reserve the widest value this mode can show, so the item keeps one width while numbers change.
        // Menu bar managers such as Thaw re-check the layout whenever an item resizes.
        let widest: String? = {
            switch store.menuText {
            case .free: return String(repeating: "8", count: max(2, String(fleet.gpus).count))
            case .utilization: return "100%"
            case .power: return fleet.power >= 1000 ? "88.8kW" : "888W"
            case .jobs: return "88"
            case .none: return nil
            }
        }()
        let measure = { (s: String) in (s as NSString).size(withAttributes: [.font: font]) }
        let textSize: NSSize = text.map { t in
            let a = measure(t), b = widest.map(measure) ?? .zero
            return NSSize(width: ceil(max(a.width, b.width)), height: a.height)
        } ?? .zero
        let suffixSize = suffix.map { ($0 as NSString).size(withAttributes: [.font: small]) } ?? .zero

        var width: CGFloat = 0
        if alert { width += 5 + 4 }
        let stripWidth = groups.enumerated().reduce(CGFloat(0)) { w, g in
            w + CGFloat(g.element.count) * column + CGFloat(max(0, g.element.count - 1)) * gap + (g.offset > 0 ? hostGap : 0)
        }
        if showStrip { width += stripWidth }
        if text != nil { width += (showStrip ? 5 : 0) + textSize.width + (suffix != nil ? 2 + suffixSize.width : 0) }
        if width == 0 { return idle(error: false) }
        width = ceil(width) + 1

        let image = NSImage(size: NSSize(width: width, height: height), flipped: false) { _ in
            appearance().performAsCurrentDrawingAppearance {
                let ink = NSColor.labelColor, hot = NSColor.systemOrange
                var x: CGFloat = 0.5
                if alert {
                    hot.setFill(); NSBezierPath(ovalIn: NSRect(x: x, y: height / 2 - 2.5 + 3, width: 5, height: 5)).fill()
                    x += 9
                }
                if showStrip {
                    let y0 = (height - barHeight) / 2
                    for (gi, cols) in groups.enumerated() {
                        if gi > 0 { x += hostGap }
                        for (ci, c) in cols.enumerated() {
                            if ci > 0 { x += gap }
                            let colour = c.hot ? hot : ink
                            let full = NSRect(x: x, y: y0, width: column, height: barHeight)
                            if c.free {
                                colour.withAlphaComponent(0.55).setFill()
                                NSBezierPath(roundedRect: NSRect(x: x, y: y0, width: column, height: 2), xRadius: 1, yRadius: 1).fill()
                            } else {
                                colour.withAlphaComponent(0.2).setFill()
                                NSBezierPath(roundedRect: full, xRadius: 1, yRadius: 1).fill()
                                colour.withAlphaComponent(0.55).setStroke()
                                let outline = NSBezierPath(roundedRect: full.insetBy(dx: 0.4, dy: 0.4), xRadius: 1, yRadius: 1)
                                outline.lineWidth = 0.8; outline.stroke()
                                let h = max(c.util > 0.02 ? 2 : 0, barHeight * CGFloat(min(1, c.util)))
                                if h > 0 {
                                    colour.setFill()
                                    NSBezierPath(roundedRect: NSRect(x: x, y: y0, width: column, height: h), xRadius: 1, yRadius: 1).fill()
                                }
                            }
                            x += column
                        }
                    }
                }
                if let text {
                    if showStrip { x += 5 }
                    let actual = (text as NSString).size(withAttributes: [.font: font]).width
                    (text as NSString).draw(at: NSPoint(x: x + textSize.width - actual, y: (height - textSize.height) / 2), withAttributes: [.font: font, .foregroundColor: ink])
                    x += textSize.width
                    if let suffix {
                        x += 2
                        (suffix as NSString).draw(at: NSPoint(x: x, y: (height - textSize.height) / 2 + 1.5),
                                                  withAttributes: [.font: small, .foregroundColor: ink.withAlphaComponent(0.65)])
                    }
                }
            }
            return true
        }
        image.isTemplate = false
        return image
    }

    /// Signed out or no data yet: the app's mark as a template image.
    static func idle(error: Bool) -> NSImage {
        let size = NSSize(width: error ? 26 : 18, height: height)
        let image = NSImage(size: size, flipped: true) { _ in
            NSColor.black.setStroke()
            // The cut-corner "G" from the web icon, scaled to 14 pt.
            let pts: [(CGFloat, CGFloat)] = [(344, 152), (312, 120), (200, 120), (120, 200), (120, 312), (200, 392), (312, 392), (392, 312), (392, 264), (272, 264)]
            let s: CGFloat = 14 / 300, ox: CGFloat = 2 - 110 * s, oy: CGFloat = 4 - 110 * s
            let p = NSBezierPath()
            for (i, pt) in pts.enumerated() {
                let q = NSPoint(x: ox + pt.0 * s, y: oy + pt.1 * s)
                i == 0 ? p.move(to: q) : p.line(to: q)
            }
            p.lineWidth = 2; p.lineCapStyle = .round; p.lineJoinStyle = .round; p.stroke()
            NSColor.black.setFill()
            NSBezierPath(ovalIn: NSRect(x: ox + 392 * s - 1.2, y: oy + 152 * s - 1.2, width: 2.4, height: 2.4)).fill()
            if error {
                NSBezierPath(roundedRect: NSRect(x: 20.1, y: 5, width: 2, height: 7.5), xRadius: 1, yRadius: 1).fill()
                NSBezierPath(ovalIn: NSRect(x: 20, y: 14, width: 2.2, height: 2.2)).fill()
            }
            return true
        }
        image.isTemplate = true
        return image
    }
}
