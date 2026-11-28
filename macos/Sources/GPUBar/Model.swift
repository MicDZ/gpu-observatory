import Foundation

// Mirrors the hub's /api/snapshot and /api/jobs responses. Every field is decoded leniently so an
// older or newer hub (or a host reporting partial data) never breaks the whole snapshot.

extension KeyedDecodingContainer {
    func opt<T: Decodable>(_ key: Key) -> T? { (try? decodeIfPresent(T.self, forKey: key)) ?? nil }
}

struct AnyKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ s: String) { stringValue = s }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

struct Snapshot: Decodable {
    var serverTime: Double?
    var refreshSeconds: Double?
    var username: String?
    var hosts: [Machine]

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: AnyKey.self)
        serverTime = c.opt(AnyKey("serverTime"))
        refreshSeconds = c.opt(AnyKey("refreshSeconds"))
        username = c.opt(AnyKey("username"))
        hosts = (try? c.decode([Lossy<Machine>].self, forKey: AnyKey("hosts")))?.compactMap(\.value) ?? []
    }
}

/// Skips individual malformed elements instead of failing the array.
struct Lossy<T: Decodable>: Decodable {
    var value: T?
    init(from d: Decoder) throws { value = try? T(from: d) }
}

struct Machine: Decodable, Identifiable {
    var id: String
    var name: String
    var hostname: String?
    var status: String
    var receivedAt: Double?
    var error: String?
    var driverVersion: String?
    var gpus: [GPU]
    var jobs: [Job]
    var cpuPercent: Double?
    var memoryPercent: Double?
    var memoryUsed: Double?
    var memoryTotal: Double?

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: AnyKey.self)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        name = c.opt(AnyKey("name")) ?? id
        hostname = c.opt(AnyKey("hostname"))
        status = c.opt(AnyKey("status")) ?? "waiting"
        receivedAt = c.opt(AnyKey("receivedAt"))
        error = c.opt(AnyKey("error"))
        driverVersion = c.opt(AnyKey("driverVersion"))
        gpus = ((try? c.decode([Lossy<GPU>].self, forKey: AnyKey("gpus")))?.compactMap(\.value) ?? []).sorted { $0.index < $1.index }
        jobs = (try? c.decode([Lossy<Job>].self, forKey: AnyKey("jobs")))?.compactMap(\.value) ?? []
        if let s = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("system")) {
            if let cpu = try? s.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("cpu")) { cpuPercent = cpu.opt(AnyKey("percent")) }
            if let m = try? s.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("memory")) {
                memoryPercent = m.opt(AnyKey("percent")); memoryUsed = m.opt(AnyKey("used")); memoryTotal = m.opt(AnyKey("total"))
            }
        }
    }

    var online: Bool { status == "online" }
    func job(on gpu: Int) -> Job? { jobs.first { $0.gpus.contains(gpu) } }
}

struct GPU: Decodable, Identifiable {
    var index: Int
    var uuid: String?
    var name: String
    var utilization: Double?
    var memoryUsed: Double?   // MiB
    var memoryTotal: Double?  // MiB
    var temperature: Double?
    var powerDraw: Double?
    var powerLimit: Double?
    var processesAvailable: Bool
    var processes: [GPUProcess]

    var id: Int { index }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: AnyKey.self)
        index = try c.decode(Int.self, forKey: AnyKey("index"))
        uuid = c.opt(AnyKey("uuid"))
        name = c.opt(AnyKey("name")) ?? "GPU"
        utilization = c.opt(AnyKey("utilization"))
        memoryUsed = c.opt(AnyKey("memoryUsed"))
        memoryTotal = c.opt(AnyKey("memoryTotal"))
        temperature = c.opt(AnyKey("temperature"))
        powerDraw = c.opt(AnyKey("powerDraw"))
        powerLimit = c.opt(AnyKey("powerLimit"))
        processesAvailable = c.opt(AnyKey("processesAvailable")) ?? false
        processes = (try? c.decode([Lossy<GPUProcess>].self, forKey: AnyKey("processes")))?.compactMap(\.value) ?? []
    }

    /// Same rule as the web dashboard's "idle only" filter.
    var isFree: Bool { processesAvailable && processes.isEmpty && (utilization ?? 100) < 5 }
    var memoryFraction: Double { guard let u = memoryUsed, let t = memoryTotal, t > 0 else { return 0 }; return u / t }
    var powerFraction: Double { guard let u = powerDraw, let t = powerLimit, t > 0 else { return 0 }; return u / t }
    var users: [String] {
        var seen = Set<String>(); return processes.compactMap(\.username).filter { seen.insert($0).inserted }
    }
    var shortName: String {
        name.replacingOccurrences(of: "NVIDIA ", with: "").replacingOccurrences(of: "GeForce ", with: "")
    }
}

struct GPUProcess: Decodable, Identifiable {
    var pid: Int
    var username: String?
    var command: String?
    var gpuMemory: Double?
    var id: Int { pid }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: AnyKey.self)
        pid = c.opt(AnyKey("pid")) ?? 0
        username = c.opt(AnyKey("username"))
        command = c.opt(AnyKey("command"))
        gpuMemory = c.opt(AnyKey("gpuMemory"))
    }
}

struct Job: Decodable, Identifiable, Equatable {
    var id: String
    var name: String
    var project: String?
    var status: String
    var lost: Bool
    var hostId: String?
    var hostName: String?
    var gpus: [Int]
    var script: String?
    var command: String?
    var notes: String?
    var message: String?
    var progress: Double?
    var createdAt: Double?
    var plannedAt: Double?
    var startedAt: Double?
    var endedAt: Double?
    var durationMs: Double?
    var gpuHours: Double?
    var ramMiB: Double?
    var vramMiB: Double?
    var peakRamMiB: Double?
    var peakVramMiB: Double?
    var avgUtilization: Double?
    var exitCode: Int?
    var agent: String?

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: AnyKey.self)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        name = c.opt(AnyKey("name")) ?? id
        project = c.opt(AnyKey("project"))
        status = c.opt(AnyKey("status")) ?? "queued"
        lost = c.opt(AnyKey("lost")) ?? false
        hostId = c.opt(AnyKey("hostId"))
        hostName = c.opt(AnyKey("hostName")) ?? c.opt(AnyKey("hostname"))
        gpus = c.opt(AnyKey("gpus")) ?? []
        script = c.opt(AnyKey("script"))
        command = c.opt(AnyKey("command"))
        notes = c.opt(AnyKey("notes"))
        message = c.opt(AnyKey("message"))
        progress = c.opt(AnyKey("progress"))
        createdAt = c.opt(AnyKey("createdAt"))
        plannedAt = c.opt(AnyKey("plannedAt"))
        startedAt = c.opt(AnyKey("startedAt"))
        endedAt = c.opt(AnyKey("endedAt"))
        durationMs = c.opt(AnyKey("durationMs"))
        gpuHours = c.opt(AnyKey("gpuHours"))
        ramMiB = c.opt(AnyKey("ramMiB"))
        vramMiB = c.opt(AnyKey("vramMiB"))
        peakRamMiB = c.opt(AnyKey("peakRamMiB"))
        peakVramMiB = c.opt(AnyKey("peakVramMiB"))
        avgUtilization = c.opt(AnyKey("avgUtilization"))
        exitCode = c.opt(AnyKey("exitCode"))
        agent = c.opt(AnyKey("agent"))
    }

    var state: String { lost ? "lost" : status }
    var finished: Bool { ["succeeded", "failed", "cancelled"].contains(status) }
    func elapsed(now: Date) -> Double? {
        if status == "running", let s = startedAt { return max(0, now.timeIntervalSince1970 * 1000 - s) }
        return durationMs
    }
    func liveGPUHours(now: Date) -> Double? {
        if status == "running", let s = startedAt, !gpus.isEmpty { return Double(gpus.count) * max(0, now.timeIntervalSince1970 * 1000 - s) / 3_600_000 }
        return gpuHours
    }
    var location: String {
        [hostName, gpus.isEmpty ? nil : "GPU " + gpus.map(String.init).joined(separator: ",")].compactMap { $0 }.joined(separator: " · ")
    }
}

struct JobList: Decodable {
    var jobs: [Job]
    var summary: JobSummary?
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: AnyKey.self)
        jobs = (try? c.decode([Lossy<Job>].self, forKey: AnyKey("jobs")))?.compactMap(\.value) ?? []
        summary = c.opt(AnyKey("summary"))
    }
}

struct JobSummary: Decodable {
    var running: Int?
    var queued: Int?
    var finished: Int?
    var gpuHours: Double?
}

struct AppUser: Decodable { var username: String }
struct LoginResponse: Decodable { var token: String; var user: AppUser }
struct ErrorResponse: Decodable { var error: String? }
