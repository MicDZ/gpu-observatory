import SwiftUI

@MainActor
enum Actions {
    static var openSettings: () -> Void = {}
    static var openDashboard: () -> Void = {}
    static var close: () -> Void = {}
}

// MARK: Building blocks

struct Bar: View {
    var value: Double
    var color: Color
    var height: CGFloat = 5
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.track)
                Capsule().fill(color).frame(width: max(value > 0.005 ? height : 0, g.size.width * min(1, max(0, value))))
            }
        }
        .frame(height: height)
    }
}

struct Dot: View {
    var color: Color
    var size: CGFloat = 7
    var body: some View {
        Circle().fill(color).frame(width: size, height: size)
            .background(Circle().fill(color.opacity(0.25)).frame(width: size + 5, height: size + 5))
    }
}

private struct HeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// A scroll view that is only as tall as its content, up to a limit.
struct FitScroll<Content: View>: View {
    var maxHeight: CGFloat
    @ViewBuilder var content: Content
    @State private var height: CGFloat = 120
    var body: some View {
        ScrollView {
            content.background(GeometryReader { Color.clear.preference(key: HeightKey.self, value: $0.size.height) })
        }
        .onPreferenceChange(HeightKey.self) { height = $0 }
        .frame(height: min(max(height, 40), maxHeight))
    }
}

// MARK: Popover

struct PopoverView: View {
    @Bindable var store: Store
    @AppStorage("tab") private var tab = "gpu"
    @State private var expanded: Set<String>

    init(store: Store, initialExpanded: Set<String> = []) {
        self.store = store
        _expanded = State(initialValue: initialExpanded)
    }

    var body: some View {
        let _ = store.language  // re-render when the language changes
        Group {
            if store.signedIn { content } else { LoginView(store: store) }
        }
        .frame(width: 420)
    }

    private var content: some View {
        VStack(spacing: 0) {
            SummaryView(store: store).padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 10)
            let alerts = store.alerts
            if !alerts.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(alerts.prefix(4), id: \.self) { a in
                        Label(a, systemImage: "exclamationmark.triangle.fill").lineLimit(1)
                    }
                }
                .font(.system(size: 11)).foregroundStyle(.orange)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.bottom, 8)
            }
            Picker("", selection: $tab) {
                Text("GPU").tag("gpu")
                Text(L("训练任务") + (store.fleet.runningJobs > 0 ? " \(store.fleet.runningJobs)" : "")).tag("jobs")
            }
            .pickerStyle(.segmented).labelsHidden()
            .padding(.horizontal, 14).padding(.bottom, 8)
            Divider()
            FitScroll(maxHeight: 520) {
                Group {
                    if tab == "jobs" { JobsView(store: store, expanded: $expanded) } else { HostsView(store: store, expanded: $expanded) }
                }
                .padding(.vertical, 6)
            }
            Divider()
            FooterView(store: store)
        }
    }
}

struct SummaryView: View {
    var store: Store
    var body: some View {
        let f = store.fleet
        HStack(alignment: .top, spacing: 14) {
            VStack(alignment: .leading, spacing: 3) {
                Text(L("空闲 GPU")).font(.system(size: 10)).foregroundStyle(.secondary)
                HStack(alignment: .firstTextBaseline, spacing: 1) {
                    Text("\(f.free)").font(.system(size: 22, weight: .semibold).monospacedDigit())
                        .foregroundStyle(f.free > 0 ? Palette.util : .primary)
                    Text("/\(f.gpus)").font(.system(size: 12).monospacedDigit()).foregroundStyle(.secondary)
                }
            }
            .fixedSize()
            tile(L("利用率"), String(format: "%.0f", f.utilization), "%", f.utilization / 100, Palette.util)
            tile(L("显存"), Fmt.gib(f.memoryUsed), "/" + Fmt.gib(f.memoryTotal) + " G", f.memoryTotal > 0 ? f.memoryUsed / f.memoryTotal : 0, Palette.memory)
            tile(L("功耗"), String(format: f.power >= 1000 ? "%.2f" : "%.0f", f.power >= 1000 ? f.power / 1000 : f.power),
                 f.power >= 1000 ? "/" + String(format: "%.1f", f.powerLimit / 1000) + " kW" : "/" + String(format: "%.0f", f.powerLimit) + " W",
                 f.powerLimit > 0 ? f.power / f.powerLimit : 0, Palette.power)
        }
    }

    private func tile(_ label: String, _ value: String, _ unit: String, _ fraction: Double, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.system(size: 10)).foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 1) {
                Text(value).font(.system(size: 15, weight: .semibold).monospacedDigit())
                Text(unit).font(.system(size: 10).monospacedDigit()).foregroundStyle(.secondary).lineLimit(1)
            }
            Bar(value: fraction, color: color, height: 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct FooterView: View {
    var store: Store
    var body: some View {
        HStack(spacing: 12) {
            if let e = store.error {
                Label(e, systemImage: "wifi.exclamationmark").foregroundStyle(.orange).lineLimit(1)
            } else if let t = store.updatedAt {
                Text(t, format: .dateTime.hour().minute().second()).monospacedDigit().foregroundStyle(.secondary)
            }
            Spacer()
            icon("arrow.clockwise", L("刷新")) { Task { await store.refresh(jobs: true) } }
            icon("safari", L("打开网页")) { Actions.openDashboard() }
            icon("gearshape", L("设置…")) { Actions.openSettings() }
            icon("power", L("退出")) { NSApp.terminate(nil) }
        }
        .font(.system(size: 11))
        .padding(.horizontal, 14).padding(.vertical, 8)
    }

    private func icon(_ name: String, _ help: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: name).frame(width: 18, height: 18) }
            .buttonStyle(.borderless).help(help)
    }
}

// MARK: GPU hosts

struct HostsView: View {
    var store: Store
    @Binding var expanded: Set<String>

    var body: some View {
        let hosts = (store.snapshot?.hosts ?? []).filter { $0.online || store.recentlyOffline($0) || !$0.gpus.isEmpty && $0.status != "offline" }
        let stale = (store.snapshot?.hosts ?? []).filter { h in !hosts.contains { $0.id == h.id } }
        VStack(alignment: .leading, spacing: 10) {
            if hosts.isEmpty && stale.isEmpty { Text(L("没有 GPU 主机。")).foregroundStyle(.secondary).padding(14) }
            ForEach(hosts) { h in HostSection(host: h, store: store, expanded: $expanded) }
            if !stale.isEmpty {
                // Hosts silent for over a day: one quiet line, no rows.
                HStack(spacing: 6) {
                    Dot(color: .secondary, size: 6)
                    Text(stale.map(\.name).joined(separator: ", ")).lineLimit(1)
                    Spacer()
                    Text(L("离线")).foregroundStyle(.secondary)
                }
                .font(.system(size: 11)).foregroundStyle(.secondary).padding(.horizontal, 14)
            }
        }
    }
}

struct HostSection: View {
    var host: Machine
    var store: Store
    @Binding var expanded: Set<String>
    @State private var dropTarget = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                Dot(color: Palette.state(host.status), size: 6)
                Text(host.name).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                if let model = commonModel { Text(model).font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1) }
                Spacer(minLength: 6)
                if host.online {
                    if let cpu = host.cpuPercent { mini("CPU", cpu, .secondary) }
                    if let mem = host.memoryPercent { mini(L("内存"), mem, .secondary) }
                } else {
                    Text("\(Fmt.stateText(host.status)) · \(Fmt.ago(host.receivedAt, now: store.now))")
                        .font(.system(size: 10)).foregroundStyle(Palette.state(host.status))
                }
            }
            .padding(.horizontal, 14).padding(.bottom, 4)
            .contentShape(Rectangle())
            .draggable(host.id) {
                HStack(spacing: 6) { Dot(color: Palette.state(host.status), size: 6); Text(host.name).font(.system(size: 12, weight: .semibold)) }
                    .padding(6).background(RoundedRectangle(cornerRadius: 5).fill(.regularMaterial))
            }
            .contextMenu {
                Button(L("移到最前")) { store.move(host.id, .first) }
                Button(L("上移")) { store.move(host.id, .up) }
                Button(L("下移")) { store.move(host.id, .down) }
                Button(L("移到最后")) { store.move(host.id, .last) }
            }
            ForEach(host.gpus) { g in
                GPURow(host: host, gpu: g, store: store, expanded: $expanded)
            }
        }
        .opacity(host.online ? 1 : 0.55)
        .overlay(alignment: .top) {
            if dropTarget { Capsule().fill(Palette.memory).frame(height: 2).padding(.horizontal, 10).offset(y: -6) }
        }
        .dropDestination(for: String.self) { ids, _ in
            guard let id = ids.first, id != host.id else { return false }
            withAnimation(.easeOut(duration: 0.15)) { store.move(id, onto: host.id) }
            return true
        } isTargeted: { dropTarget = $0 }
    }

    private var commonModel: String? {
        let names = Set(host.gpus.map(\.shortName))
        guard names.count == 1, let n = names.first else { return nil }
        return host.gpus.count > 1 ? "\(host.gpus.count)× \(n)" : n
    }

    private func mini(_ label: String, _ v: Double, _ c: Color) -> some View {
        HStack(spacing: 3) {
            Text(label).foregroundStyle(.secondary)
            Bar(value: v / 100, color: .secondary, height: 3).frame(width: 22)
            Text(String(format: "%.0f%%", v)).monospacedDigit().frame(width: 28, alignment: .trailing)
        }
        .font(.system(size: 9.5))
    }
}

struct GPURow: View {
    var host: Machine
    var gpu: GPU
    var store: Store
    @Binding var expanded: Set<String>
    @State private var hover = false

    private var key: String { host.id + "#" + String(gpu.index) }

    var body: some View {
        let open = expanded.contains(key), job = host.job(on: gpu.index)
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 7) {
                Text("\(gpu.index)").font(.system(size: 9.5, design: .monospaced)).foregroundStyle(Palette.memory)
                    .frame(width: 16, height: 14).overlay(RoundedRectangle(cornerRadius: 3).stroke(Palette.memory.opacity(0.4), lineWidth: 0.8))
                HStack(spacing: 4) {
                    Bar(value: (gpu.utilization ?? 0) / 100, color: Palette.util).frame(width: 34)
                    Text(Fmt.percent(gpu.utilization)).frame(width: 32, alignment: .trailing)
                }
                HStack(spacing: 4) {
                    Bar(value: gpu.memoryFraction, color: Palette.memory).frame(width: 34)
                    (Text(Fmt.gib(gpu.memoryUsed)) + Text("/" + Fmt.gib(gpu.memoryTotal)).foregroundColor(.secondary))
                        .frame(width: 56, alignment: .leading)
                }
                Text(gpu.powerDraw.map { String(format: "%.0fW", $0) } ?? "—")
                    .foregroundStyle(gpu.powerFraction > 0.85 ? Palette.power : .primary).frame(width: 38, alignment: .trailing)
                Text(gpu.temperature.map { String(format: "%.0f°", $0) } ?? "—")
                    .foregroundStyle(Palette.temperature(gpu.temperature)).frame(width: 30, alignment: .trailing)
                Text(usersText).foregroundStyle(gpu.isFree ? Color.secondary : Palette.util).lineLimit(1).truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.system(size: 11).monospacedDigit())
            if let job, !open {
                HStack(spacing: 5) {
                    Image(systemName: "play.fill").font(.system(size: 7))
                    Text(job.name).lineLimit(1).truncationMode(.middle)
                    if let p = job.progress { Bar(value: p, color: Palette.memory, height: 3).frame(width: 40); Text(String(format: "%.0f%%", p * 100)).monospacedDigit() }
                    Spacer(minLength: 4)
                    Text(Fmt.duration(job.elapsed(now: store.now))).monospacedDigit().foregroundStyle(.secondary)
                }
                .font(.system(size: 10)).foregroundStyle(job.lost ? Palette.hot : Palette.memory)
                .padding(.leading, 23)
            }
            if open { GPUDetail(host: host, gpu: gpu, job: job, store: store).padding(.leading, 23).padding(.top, 3) }
        }
        .padding(.horizontal, 14).padding(.vertical, 4)
        .background(open || hover ? Color.primary.opacity(open ? 0.07 : 0.04) : .clear)
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture { if open { expanded.remove(key) } else { expanded.insert(key) } }
    }

    private var usersText: String {
        if gpu.isFree { return L("空闲") }
        if !gpu.processesAvailable { return L("不可读取") }
        return gpu.users.joined(separator: ", ")
    }
}

struct GPUDetail: View {
    var host: Machine
    var gpu: GPU
    var job: Job?
    var store: Store

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                Text(gpu.shortName).foregroundStyle(Palette.memory)
                Text("\(Fmt.mem(gpu.memoryUsed)) / \(Fmt.mem(gpu.memoryTotal))")
                if let l = gpu.powerLimit { Text(String(format: "%.0f / %.0f W", gpu.powerDraw ?? 0, l)) }
                if let d = host.driverVersion { Text("\(L("驱动")) \(d)") }
            }
            .font(.system(size: 10).monospacedDigit()).foregroundStyle(.secondary)
            if let job { JobCard(job: job, store: store) }
            if !gpu.processes.isEmpty {
                Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 2) {
                    ForEach(gpu.processes.sorted { ($0.gpuMemory ?? 0) > ($1.gpuMemory ?? 0) }) { p in
                        GridRow {
                            Text(p.username ?? "—").foregroundStyle(Palette.util)
                            Text(String(p.pid)).foregroundStyle(.secondary)
                            Text(p.command ?? "—").lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
                            Text(Fmt.mem(p.gpuMemory)).gridColumnAlignment(.trailing)
                        }
                    }
                }
                .font(.system(size: 10, design: .monospaced))
            }
        }
        .padding(.bottom, 4)
    }
}

/// The training job occupying a GPU, as shown inside the GPU's details.
struct JobCard: View {
    var job: Job
    var store: Store
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Dot(color: Palette.state(job.state), size: 6)
                Text(job.name).font(.system(size: 11, weight: .semibold)).lineLimit(1)
                if let p = job.project { ProjectChip(text: p) }
                Spacer()
            }
            HStack(spacing: 10) {
                if let s = job.script { Text(s).font(.system(size: 10, design: .monospaced)) }
                Text(Fmt.duration(job.elapsed(now: store.now)))
                Text("\(Fmt.hours(job.liveGPUHours(now: store.now))) GPU·h")
                Text("\(L("内存")) \(Fmt.mem(job.ramMiB ?? job.peakRamMiB))")
                Text("\(L("显存")) \(Fmt.mem(job.vramMiB ?? job.peakVramMiB))")
            }
            .font(.system(size: 10).monospacedDigit()).foregroundStyle(.secondary)
            if job.progress != nil || job.message != nil {
                HStack(spacing: 6) {
                    if let p = job.progress { Bar(value: p, color: Palette.util, height: 4).frame(width: 90); Text(String(format: "%.0f%%", p * 100)).monospacedDigit() }
                    if let m = job.message { Text(m).lineLimit(1).foregroundStyle(.secondary) }
                }
                .font(.system(size: 10))
            }
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 6).fill(Color.primary.opacity(0.05)))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.primary.opacity(0.08)))
    }
}

struct ProjectChip: View {
    var text: String
    var body: some View {
        Text(text).font(.system(size: 9.5)).foregroundStyle(Palette.memory)
            .padding(.horizontal, 5).padding(.vertical, 1)
            .background(RoundedRectangle(cornerRadius: 3).fill(Palette.memory.opacity(0.14)))
    }
}

// MARK: Training jobs

struct JobsView: View {
    var store: Store
    @Binding var expanded: Set<String>

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if store.running.isEmpty && store.queued.isEmpty && store.finished.isEmpty {
                Text(L("没有训练任务。")).foregroundStyle(.secondary).padding(14)
            }
            section(L("运行中"), store.running)
            section(L("排队中"), store.queued)
            section(L("已结束"), store.finished)
        }
    }

    @ViewBuilder private func section(_ title: String, _ jobs: [Job]) -> some View {
        if !jobs.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(title).font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
                    Text("\(jobs.count)").font(.system(size: 10).monospacedDigit()).foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 14).padding(.bottom, 3)
                ForEach(jobs) { j in JobRow(job: j, store: store, expanded: $expanded) }
            }
        }
    }
}

struct JobRow: View {
    var job: Job
    var store: Store
    @Binding var expanded: Set<String>
    @State private var hover = false

    var body: some View {
        let open = expanded.contains(job.id)
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Dot(color: Palette.state(job.state), size: 6)
                Text(job.name).font(.system(size: 11.5, weight: .medium)).lineLimit(1).truncationMode(.middle)
                if let p = job.project { ProjectChip(text: p) }
                Spacer(minLength: 6)
                trailing
            }
            HStack(spacing: 8) {
                Text(job.location.isEmpty ? "—" : job.location)
                if job.status != "queued" {
                    Text(Fmt.duration(job.elapsed(now: store.now)))
                    Text("\(Fmt.hours(job.liveGPUHours(now: store.now))) GPU·h")
                }
                if let m = job.status == "queued" ? job.notes : job.message { Text(m).lineLimit(1) }
            }
            .font(.system(size: 10).monospacedDigit()).foregroundStyle(.secondary).lineLimit(1)
            .padding(.leading, 12)
            if open { JobDetail(job: job).padding(.leading, 12).padding(.top, 3) }
        }
        .padding(.horizontal, 14).padding(.vertical, 5)
        .background(open || hover ? Color.primary.opacity(open ? 0.07 : 0.04) : .clear)
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture { if open { expanded.remove(job.id) } else { expanded.insert(job.id) } }
    }

    @ViewBuilder private var trailing: some View {
        switch job.status {
        case "running":
            if let p = job.progress {
                HStack(spacing: 4) {
                    Bar(value: p, color: job.lost ? Palette.hot : Palette.util, height: 4).frame(width: 54)
                    Text(String(format: "%.0f%%", p * 100)).font(.system(size: 10.5).monospacedDigit()).frame(width: 30, alignment: .trailing)
                }
            } else if job.lost {
                Text(Fmt.stateText("lost")).font(.system(size: 10.5)).foregroundStyle(Palette.hot)
            } else {
                Text(Fmt.when(job.startedAt)).font(.system(size: 10.5).monospacedDigit()).foregroundStyle(.secondary)
            }
        case "queued":
            Text(job.plannedAt.map { "⏲ " + Fmt.when($0) } ?? Fmt.when(job.createdAt))
                .font(.system(size: 10.5).monospacedDigit()).foregroundStyle(.secondary)
        default:
            HStack(spacing: 6) {
                Text(Fmt.when(job.endedAt)).monospacedDigit().foregroundStyle(.secondary)
                Text(Fmt.stateText(job.status) + (job.status == "failed" && (job.exitCode ?? 0) != 0 ? " · \(job.exitCode!)" : ""))
                    .foregroundStyle(job.status == "succeeded" ? Palette.util : job.status == "failed" ? Palette.hot : .secondary)
            }
            .font(.system(size: 10.5))
        }
    }
}

struct JobDetail: View {
    var job: Job
    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 2) {
            row(L("启动脚本"), job.script, mono: true)
            row(L("命令"), job.command, mono: true)
            row(L("说明"), job.notes)
            if job.status == "queued" { row(L("计划开始"), job.plannedAt.map(Fmt.when)) }
            row(L("开始"), job.startedAt.map(Fmt.when))
            row(L("结束"), job.endedAt.map(Fmt.when))
            row(L("峰值内存"), job.peakRamMiB.map(Fmt.mem))
            row(L("峰值显存"), job.peakVramMiB.map(Fmt.mem))
            row(L("平均利用率"), job.avgUtilization.map { String(format: "%.0f%%", $0) })
            row(L("退出码"), job.exitCode.map(String.init))
        }
        .font(.system(size: 10))
        .padding(.bottom, 3)
        .textSelection(.enabled)
    }

    @ViewBuilder private func row(_ label: String, _ value: String?, mono: Bool = false) -> some View {
        if let value, !value.isEmpty {
            GridRow(alignment: .firstTextBaseline) {
                Text(label).foregroundStyle(.secondary)
                Text(value).font(mono ? .system(size: 10, design: .monospaced) : .system(size: 10)).lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}
