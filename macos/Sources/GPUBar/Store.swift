import Foundation
import Observation
import SwiftUI
import ServiceManagement
import UserNotifications

enum MenuText: String, CaseIterable, Identifiable {
    case free, utilization, power, jobs, none
    var id: String { rawValue }
    var label: String {
        switch self {
        case .free: return L("空闲 GPU")
        case .utilization: return L("平均利用率")
        case .power: return L("总功耗")
        case .jobs: return L("运行中的任务")
        case .none: return L("不显示")
        }
    }
}

struct Fleet {
    var hostsOnline = 0, hostsTotal = 0, gpus = 0, free = 0
    var utilization: Double = 0
    var memoryUsed: Double = 0, memoryTotal: Double = 0
    var power: Double = 0, powerLimit: Double = 0
    var runningJobs = 0
}

@MainActor @Observable
final class Store {
    private let defaults = UserDefaults.standard
    private var persist = true

    var server: String { didSet { if persist { defaults.set(server, forKey: "server") } } }
    var username: String? { didSet { if persist { defaults.set(username, forKey: "username") } } }
    private(set) var token: String?

    var menuText: MenuText { didSet { if persist { defaults.set(menuText.rawValue, forKey: "menuText") }; changed() } }
    var showStrip: Bool { didSet { if persist { defaults.set(showStrip, forKey: "showStrip") }; changed() } }
    var interval: Int { didSet { if persist { defaults.set(interval, forKey: "interval") }; schedule() } }
    var language: String { didSet { if persist { defaults.set(language, forKey: "language") }; changed() } }
    var notify: Bool { didSet { if persist { defaults.set(notify, forKey: "notify") }; if notify { requestNotifications() } } }

    var snapshot: Snapshot?
    /// Host display order (ids). Hosts not listed keep the hub's order after the listed ones.
    var hostOrder: [String] { didSet { if persist { defaults.set(hostOrder, forKey: "hostOrder") }; applyOrder(); changed() } }
    var running: [Job] = []
    var queued: [Job] = []
    var finished: [Job] = []
    var jobSummary: JobSummary?
    var updatedAt: Date?
    var error: String?
    var loading = false
    var now = Date()

    var popoverOpen = false { didSet { if popoverOpen { Task { await refresh(jobs: true) } }; schedule() } }
    /// Called whenever the menu bar item needs redrawing.
    var onChange: (() -> Void)?

    private var timer: Timer?
    private var lastJobsFetch = Date.distantPast
    private var knownRunning: [String: Job] = [:]
    private var knownLost = Set<String>()
    private var knownOnline = Set<String>()
    private var baseline = false

    init() {
        server = defaults.string(forKey: "server") ?? ""
        username = defaults.string(forKey: "username")
        menuText = MenuText(rawValue: defaults.string(forKey: "menuText") ?? "") ?? .free
        showStrip = defaults.object(forKey: "showStrip") as? Bool ?? true
        interval = max(5, defaults.object(forKey: "interval") as? Int ?? 15)
        notify = defaults.object(forKey: "notify") as? Bool ?? true
        language = defaults.string(forKey: "language") ?? "system"
        hostOrder = defaults.stringArray(forKey: "hostOrder") ?? []
        token = Keychain.load(server)
    }

    /// Render mode: talks to the given server with the given token and writes nothing to disk.
    convenience init(ephemeralServer: String, token: String) {
        self.init()
        persist = false
        server = ephemeralServer
        self.token = token
        notify = false
    }

    var signedIn: Bool { token != nil }
    var api: API? { (try? API.normalize(server)).map { API(base: $0, token: token) } }

    func start() {
        schedule()
        Task { await refresh(jobs: true) }
        if notify { requestNotifications() }
    }

    private func schedule() {
        timer?.invalidate()
        guard signedIn else { return }
        let seconds = popoverOpen ? 5 : Double(interval)
        timer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.refresh() }
        }
    }

    private func changed() { onChange?() }

    // MARK: Data

    func refresh(jobs forceJobs: Bool = false) async {
        guard let api, signedIn, !loading else { changed(); return }
        loading = true
        defer { loading = false; now = Date(); changed() }
        do {
            let snap: Snapshot = try await api.get("/api/snapshot")
            let wasRunning = knownRunning
            var ordered = snap
            ordered.hosts = sorted(snap.hosts)
            snapshot = ordered
            running = snap.hosts.flatMap(\.jobs)
            updatedAt = Date()
            error = nil
            // Jobs that left the running set need their final status from the finished list.
            let ended = Set(wasRunning.keys).subtracting(running.map(\.id))
            let jobsDue = Date().timeIntervalSince(lastJobsFetch) > (popoverOpen ? 10 : 60)
            if forceJobs || jobsDue || !ended.isEmpty { await refreshJobs(api) }
            notifyChanges(snap, ended: ended, previous: wasRunning)
        } catch APIError.unauthorized {
            signOutLocally()
            error = APIError.unauthorized.errorDescription
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func refreshJobs(_ api: API) async {
        lastJobsFetch = Date()
        async let q: JobList = api.get("/api/jobs?state=queued&limit=50")
        async let f: JobList = api.get("/api/jobs?state=finished&limit=20")
        async let r: JobList = api.get("/api/jobs?state=running&limit=200")
        if let q = try? await q { queued = q.jobs }
        if let f = try? await f { finished = f.jobs }
        if let r = try? await r { running = r.jobs; jobSummary = r.summary }
    }

    var fleet: Fleet {
        var f = Fleet()
        guard let hosts = snapshot?.hosts else { return f }
        f.hostsTotal = hosts.count
        var util = 0.0, utilCount = 0
        for h in hosts where h.online {
            f.hostsOnline += 1
            for g in h.gpus {
                f.gpus += 1
                if g.isFree { f.free += 1 }
                if let u = g.utilization { util += u; utilCount += 1 }
                f.memoryUsed += g.memoryUsed ?? 0; f.memoryTotal += g.memoryTotal ?? 0
                f.power += g.powerDraw ?? 0; f.powerLimit += g.powerLimit ?? 0
            }
        }
        f.utilization = utilCount > 0 ? util / Double(utilCount) : 0
        f.runningJobs = running.filter { $0.status == "running" }.count
        return f
    }

    /// Hosts shown in the strip and popover: online ones plus hosts that reported within the last day.
    /// Long-dead devices stay in the list but do not raise alerts.
    func recentlyOffline(_ h: Machine) -> Bool {
        guard !h.online, let r = h.receivedAt else { return false }
        return now.timeIntervalSince1970 * 1000 - r < 86_400_000
    }

    var alerts: [String] {
        guard let hosts = snapshot?.hosts else { return error.map { [$0] } ?? [] }
        var a: [String] = []
        for h in hosts where recentlyOffline(h) { a.append("\(h.name) · \(L("离线"))") }
        for h in hosts where h.online { for g in h.gpus where (g.temperature ?? 0) >= 88 { a.append("\(h.name) GPU \(g.index) · \(Int(g.temperature!))°") } }
        for j in running where j.lost { a.append("\(j.name) · \(L("失联"))") }
        if let error { a.append(error) }
        return a
    }

    // MARK: Host order

    func sorted(_ hosts: [Machine]) -> [Machine] {
        let rank = Dictionary(hostOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        return hosts.enumerated().sorted { a, b in
            let ra = rank[a.element.id] ?? Int.max, rb = rank[b.element.id] ?? Int.max
            return ra != rb ? ra < rb : a.offset < b.offset
        }.map(\.element)
    }

    private func applyOrder() {
        guard var snap = snapshot else { return }
        snap.hosts = sorted(snap.hosts)
        snapshot = snap
    }

    /// Moves a host to the position of another (drag and drop in the popover).
    func move(_ id: String, onto target: String) {
        guard id != target, var ids = snapshot?.hosts.map(\.id), let from = ids.firstIndex(of: id) else { return }
        ids.remove(at: from)
        let to = ids.firstIndex(of: target).map { $0 + (from <= $0 ? 1 : 0) } ?? ids.count
        ids.insert(id, at: min(to, ids.count))
        hostOrder = ids
    }

    enum Step { case first, up, down, last }
    func move(_ id: String, _ step: Step) {
        guard var ids = snapshot?.hosts.map(\.id), let i = ids.firstIndex(of: id) else { return }
        ids.remove(at: i)
        switch step {
        case .first: ids.insert(id, at: 0)
        case .up: ids.insert(id, at: max(0, i - 1))
        case .down: ids.insert(id, at: min(ids.count, i + 1))
        case .last: ids.append(id)
        }
        hostOrder = ids
    }

    func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        guard var ids = snapshot?.hosts.map(\.id) else { return }
        ids.move(fromOffsets: source, toOffset: destination)
        hostOrder = ids
    }

    // MARK: Account

    func signIn(server: String, username: String, password: String) async throws {
        let base = try API.normalize(server)
        let device = Host.current().localizedName ?? "Mac"
        let result = try await API(base: base, token: nil).login(username: username, password: password, device: device)
        self.server = base.absoluteString
        Keychain.save(result.token, for: self.server)
        token = result.token
        self.username = result.user.username
        error = nil
        baseline = false
        schedule()
        await refresh(jobs: true)
    }

    func signOut() async {
        await api?.logout()
        signOutLocally()
    }

    private func signOutLocally() {
        Keychain.delete(server)
        token = nil
        snapshot = nil; running = []; queued = []; finished = []; jobSummary = nil
        knownRunning = [:]; knownLost = []; knownOnline = []; baseline = false
        timer?.invalidate()
        changed()
    }

    // MARK: Launch at login

    var launchAtLogin: Bool {
        get { SMAppService.mainApp.status == .enabled }
        set { try? newValue ? SMAppService.mainApp.register() : SMAppService.mainApp.unregister() }
    }

    // MARK: Notifications

    private func requestNotifications() {
        guard Bundle.main.bundleIdentifier != nil else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    private func post(_ title: String, _ body: String) {
        guard notify, Bundle.main.bundleIdentifier != nil else { return }
        let c = UNMutableNotificationContent()
        c.title = title; c.body = body; c.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
    }

    private func notifyChanges(_ snap: Snapshot, ended: Set<String>, previous: [String: Job]) {
        let online = Set(snap.hosts.filter(\.online).map(\.id))
        defer {
            knownRunning = Dictionary(running.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            knownLost = Set(running.filter(\.lost).map(\.id))
            knownOnline = online
            baseline = true
        }
        guard baseline else { return }
        for id in ended {
            guard let job = finished.first(where: { $0.id == id }) ?? previous[id] else { continue }
            let title = job.status == "succeeded" ? L("训练任务已完成") : job.status == "failed" ? L("训练任务失败") : job.status == "cancelled" ? L("训练任务已取消") : nil
            guard let title else { continue }
            var body = job.name
            if let h = job.gpuHours { body += " · \(Fmt.hours(h)) GPU·h" }
            if let m = job.message, !m.isEmpty { body += "\n" + m }
            post(title, body)
        }
        for j in running where j.lost && !knownLost.contains(j.id) { post(L("训练任务失联"), "\(j.name) · \(j.location)") }
        for h in snap.hosts where knownOnline.contains(h.id) && !online.contains(h.id) { post(L("主机离线"), h.name) }
    }
}
