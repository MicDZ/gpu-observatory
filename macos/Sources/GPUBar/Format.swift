import Foundation
import SwiftUI

// Chinese is the source language (as on the web dashboard); English is used when the system prefers it.
var useChinese: Bool {
    switch UserDefaults.standard.string(forKey: "language") ?? "system" {
    case "zh": return true
    case "en": return false
    default: return (Locale.preferredLanguages.first ?? "zh").hasPrefix("zh")
    }
}

private let english: [String: String] = [
    "空闲": "free", "服务器": "Server", "用户名": "Username", "密码": "Password", "登录": "Sign in", "退出登录": "Sign out",
    "服务器地址必须使用 https://": "The server address must use https://", "服务器地址无效": "Invalid server address",
    "登录已失效，请重新登录": "Session expired. Please sign in again.", "用户名或密码错误": "Wrong username or password",
    "请输入用户名和密码": "Enter username and password", "登录尝试过多，请稍后重试": "Too many attempts. Try again later.",
    "训练任务": "Training jobs", "运行中": "Running", "排队中": "Queued", "已结束": "Finished", "已完成": "Succeeded",
    "失败": "Failed", "已取消": "Cancelled", "失联": "Lost", "离线": "Offline", "等待上报": "Waiting", "异常": "Error",
    "没有 GPU 主机。": "No GPU hosts.", "没有训练任务。": "No training jobs.", "打开网页": "Open dashboard",
    "设置…": "Settings…", "退出": "Quit", "刷新": "Refresh", "菜单栏": "Menu bar", "GPU 条": "GPU strip",
    "旁边显示": "Text", "空闲 GPU": "Free GPUs", "平均利用率": "Average utilization", "总功耗": "Total power",
    "运行中的任务": "Running jobs", "不显示": "None", "刷新间隔": "Refresh interval", "通知": "Notifications",
    "训练任务结束或主机离线时通知": "Notify when a training job ends or a host goes offline", "开机启动": "Launch at login",
    "账号": "Account", "通用": "General", "秒": "s", "启动脚本": "Script", "命令": "Command", "说明": "Notes",
    "开始": "Started", "结束": "Ended", "峰值内存": "Peak RAM", "峰值显存": "Peak VRAM", "退出码": "Exit code",
    "计划开始": "Planned", "进程": "Processes", "驱动": "Driver", "不可读取": "unavailable", "更新于": "Updated",
    "连接失败": "Connection failed", "训练任务已完成": "Training job succeeded", "训练任务失败": "Training job failed",
    "训练任务已取消": "Training job cancelled", "训练任务失联": "Training job lost", "主机离线": "Host offline",
    "GPU 主机": "GPU hosts", "内存": "RAM", "显存": "VRAM", "功耗": "Power", "利用率": "Utilization",
    "需要 macOS 13 或更高版本，并把应用放在“应用程序”文件夹。": "Requires the app to be in the Applications folder.",
    "仅读取数据；密钥保存在钥匙串中，可在网页「我的设备」中撤销。": "Read-only access. The token is kept in your Keychain and can be revoked under My devices.",
    "温度": "Temperature", "语言": "Language", "主机顺序": "Host order", "恢复默认": "Reset", "移到最前": "Move to top", "上移": "Move up", "下移": "Move down", "移到最后": "Move to bottom", "跟随系统": "System", "用户": "Users",
]

func L(_ zh: String) -> String { useChinese ? zh : (english[zh] ?? zh) }

enum Palette {
    static let util = Color(red: 0x8e / 255, green: 0xe3 / 255, blue: 0xb4 / 255)
    static let memory = Color(red: 0x96 / 255, green: 0xba / 255, blue: 0xff / 255)
    static let power = Color(red: 0xe8 / 255, green: 0xc0 / 255, blue: 0x7a / 255)
    static let hot = Color(red: 0xff / 255, green: 0x9b / 255, blue: 0x85 / 255)
    static let track = Color.primary.opacity(0.12)

    static func temperature(_ t: Double?) -> Color {
        guard let t else { return .secondary }
        return t >= 85 ? hot : t >= 75 ? power : t < 45 ? .secondary : .primary
    }
    static func state(_ s: String) -> Color {
        switch s {
        case "running", "online", "succeeded": return util
        case "queued": return memory
        case "failed", "lost", "offline", "error": return hot
        default: return .secondary
        }
    }
}

enum Fmt {
    static func gib(_ mib: Double?) -> String {
        guard let mib, mib > 0 else { return "0" }
        let g = mib / 1024
        return g >= 100 || abs(g - g.rounded()) < 0.05 ? String(format: "%.0f", g) : String(format: "%.1f", g)
    }
    static func mem(_ mib: Double?) -> String {
        guard let mib, mib > 0 else { return "—" }
        return mib >= 1024 ? gib(mib) + " G" : String(format: "%.0f M", mib)
    }
    static func bytes(_ b: Double?) -> String { mem(b.map { $0 / 1_048_576 }) }
    static func percent(_ v: Double?) -> String { v.map { String(format: "%.0f%%", $0) } ?? "—" }
    static func watts(_ v: Double?) -> String { v.map { $0 >= 1000 ? String(format: "%.2f kW", $0 / 1000) : String(format: "%.0f W", $0) } ?? "—" }
    static func hours(_ v: Double?) -> String {
        guard let v else { return "—" }
        return v >= 100 ? String(format: "%.0f", v) : v >= 10 ? String(format: "%.1f", v) : String(format: "%.2f", v)
    }
    static func duration(_ ms: Double?) -> String {
        guard let ms, ms >= 0 else { return "—" }
        let m = Int(ms / 60000), d = m / 1440, h = m % 1440 / 60, mm = m % 60
        if d > 0 { return "\(d)d \(h)h" }
        if h > 0 { return String(format: "%dh %02dm", h, mm) }
        if m > 0 { return "\(m)m" }
        return "\(Int(ms / 1000))s"
    }
    static func ago(_ ms: Double?, now: Date) -> String {
        guard let ms else { return "—" }
        return duration(now.timeIntervalSince1970 * 1000 - ms)
    }
    static func when(_ ms: Double?) -> String {
        guard let ms else { return "—" }
        let d = Date(timeIntervalSince1970: ms / 1000), f = DateFormatter()
        f.dateFormat = Calendar.current.isDateInToday(d) ? "HH:mm" : "MM-dd HH:mm"
        return f.string(from: d)
    }
    static func stateText(_ s: String) -> String {
        L(["queued": "排队中", "running": "运行中", "succeeded": "已完成", "failed": "失败", "cancelled": "已取消", "lost": "失联",
           "online": "运行中", "offline": "离线", "waiting": "等待上报", "error": "异常"][s] ?? s)
    }
}
