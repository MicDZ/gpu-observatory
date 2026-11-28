import SwiftUI

struct LoginView: View {
    var store: Store
    @State private var server = ""
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(nsImage: StatusRenderer.idle(error: false)).renderingMode(.template).foregroundStyle(Palette.util)
                Text("GPU Observatory").font(.system(size: 13, weight: .semibold))
            }
            VStack(spacing: 8) {
                TextField(L("服务器"), text: $server).textContentType(.URL)
                TextField(L("用户名"), text: $username).textContentType(.username)
                SecureField(L("密码"), text: $password).textContentType(.password).onSubmit(submit)
            }
            .textFieldStyle(.roundedBorder)
            if let error { Text(error).font(.system(size: 11)).foregroundStyle(Palette.hot) }
            HStack {
                Text(L("仅读取数据；密钥保存在钥匙串中，可在网页「我的设备」中撤销。"))
                    .font(.system(size: 10)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button(L("登录"), action: submit).keyboardShortcut(.defaultAction)
                    .disabled(busy || username.isEmpty || password.isEmpty || server.isEmpty)
            }
            HStack {
                Spacer()
                Button(L("退出")) { NSApp.terminate(nil) }.buttonStyle(.borderless).font(.system(size: 10)).foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .onAppear { if server.isEmpty { server = store.server }; if username.isEmpty { username = store.username ?? "" } }
    }

    private func submit() {
        guard !busy else { return }
        busy = true; error = nil
        Task {
            do { try await store.signIn(server: server, username: username, password: password); password = "" }
            catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}

struct SettingsView: View {
    @Bindable var store: Store
    @State private var launch = false

    var body: some View {
        Form {
            Section(L("菜单栏")) {
                Toggle(L("GPU 条"), isOn: $store.showStrip)
                Picker(L("旁边显示"), selection: $store.menuText) {
                    ForEach(MenuText.allCases) { Text($0.label).tag($0) }
                }
            }
            if let hosts = store.snapshot?.hosts, hosts.count > 1 {
                Section {
                    ForEach(Array(hosts.enumerated()), id: \.element.id) { i, h in
                        HStack(spacing: 8) {
                            Image(systemName: "line.3.horizontal").foregroundStyle(.tertiary)
                            Dot(color: Palette.state(h.status), size: 6)
                            Text(h.name)
                            Text(h.gpus.isEmpty ? "" : "\(h.gpus.count) GPU").foregroundStyle(.secondary).font(.system(size: 11))
                            Spacer()
                            Button { store.move(h.id, .up) } label: { Image(systemName: "chevron.up") }
                                .buttonStyle(.borderless).disabled(i == 0)
                            Button { store.move(h.id, .down) } label: { Image(systemName: "chevron.down") }
                                .buttonStyle(.borderless).disabled(i == hosts.count - 1)
                        }
                    }
                    .onMove { store.move(fromOffsets: $0, toOffset: $1) }
                } header: {
                    HStack {
                        Text(L("主机顺序"))
                        Spacer()
                        if !store.hostOrder.isEmpty { Button(L("恢复默认")) { store.hostOrder = [] }.buttonStyle(.borderless).font(.system(size: 11)) }
                    }
                }
            }
            Section(L("通用")) {
                Picker(L("刷新间隔"), selection: $store.interval) {
                    ForEach([5, 10, 15, 30, 60], id: \.self) { Text("\($0) \(L("秒"))").tag($0) }
                }
                Picker(L("语言"), selection: $store.language) {
                    Text(L("跟随系统")).tag("system"); Text("中文").tag("zh"); Text("English").tag("en")
                }
                Toggle(L("训练任务结束或主机离线时通知"), isOn: $store.notify)
                Toggle(L("开机启动"), isOn: $launch).onChange(of: launch) { _, v in store.launchAtLogin = v; launch = store.launchAtLogin }
            }
            Section(L("账号")) {
                LabeledContent(L("服务器"), value: store.server)
                if store.signedIn {
                    LabeledContent(L("用户名"), value: store.username ?? "—")
                    Button(L("退出登录")) { Task { await store.signOut() } }
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 420)
        .fixedSize(horizontal: false, vertical: true)
        .onAppear { launch = store.launchAtLogin }
    }
}
