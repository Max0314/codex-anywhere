import AppKit
import Foundation
let app = NSApplication.shared
let expected = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Fribench Connector.app")
let fm = FileManager.default
let label = "cn.fribench.connector"
let launchDomain = "gui/\(getuid())"
let data = expected.appendingPathComponent("Contents/Resources/connector")
let node = data.appendingPathComponent("runtime/node").path
let cli = data.appendingPathComponent("build/connector/owner-cli.js").path
func run(_ binary:String,_ args:[String]) -> (Int32,String) {
    let p=Process(), stream=Pipe()
    p.executableURL=URL(fileURLWithPath:binary);p.arguments=args;p.standardOutput=stream;p.standardError=stream
    do {try p.run(); let bytes=stream.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit(); return (p.terminationStatus,String(decoding:bytes,as:UTF8.self))}
    catch {return (1,error.localizedDescription)}
}
func register() throws {
    let dir=fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents")
    try fm.createDirectory(at:dir,withIntermediateDirectories:true)
    let property=dir.appendingPathComponent(label+".plist")
    let state=fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Fribench/Connector")
    try fm.createDirectory(at:state,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
    let launcher=state.appendingPathComponent("launch-agent.sh")
    let source=try Data(contentsOf:data.appendingPathComponent("scripts/mac-agent.sh"))
    if (try? Data(contentsOf:launcher)) != source { try source.write(to:launcher,options:.atomic) }
    let dict:[String:Any]=["Label":label,"ProgramArguments":["/bin/sh",launcher.path],"RunAtLoad":true,"KeepAlive":["SuccessfulExit":false],"ThrottleInterval":5]
    let bytes=try PropertyListSerialization.data(fromPropertyList:dict,format:.xml,options:0)
    try bytes.write(to:property,options:.atomic)
    if run("/bin/launchctl",["print",launchDomain+"/"+label]).0 != 0 {
        let r=run("/bin/launchctl",["bootstrap",launchDomain,property.path])
        if r.0 != 0 {throw NSError(domain:"Fribench",code:Int(r.0),userInfo:[NSLocalizedDescriptionKey:r.1])}
    }
}
final class Settings:NSObject,NSApplicationDelegate {
    var window:NSWindow!
    let status=NSTextField(wrappingLabelWithString:"正在连接…")
    let login=NSButton(title:"登录 Fribench",target:nil,action:nil)
    let update=NSButton(title:"检查更新",target:nil,action:nil)
    let selectTool=NSButton(title:"选择工具位置…",target:nil,action:nil)
    var missing:[String]=[], connected=false, working=false
    var install=false
    func applicationDidFinishLaunching(_ n:Notification) {
        if Bundle.main.bundleURL.standardizedFileURL != expected.standardizedFileURL {
            let alert=NSAlert();alert.messageText="安装 Fribench Connector";alert.informativeText="请将应用拖到个人「应用程序」目录（~/Applications），再打开。";alert.runModal();app.terminate(nil);return
        }
        window=NSWindow(contentRect:NSRect(x:0,y:0,width:450,height:200),styleMask:[.titled,.closable,.miniaturizable],backing:.buffered,defer:false)
        window.title="Fribench Connector"; window.center()
        let bar=NSMenu(), application=NSMenuItem(), menu=NSMenu()
        bar.addItem(application); application.submenu=menu
        let remove=menu.addItem(withTitle:"卸载 Fribench Connector…",action:#selector(uninstall),keyEquivalent:"")
        remove.target=self
        menu.addItem(.separator())
        menu.addItem(withTitle:"退出设置",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        app.mainMenu=bar
        let title=NSTextField(labelWithString:Host.current().localizedName ?? "我的 Mac");title.font = .boldSystemFont(ofSize:20)
        login.target=self;login.action=#selector(connectFribench);update.target=self;update.action=#selector(check)
        selectTool.target=self;selectTool.action=#selector(chooseTool);selectTool.isHidden=true
        let buttons=NSStackView(views:[login,update,selectTool]);buttons.spacing=12
        let stack=NSStackView(views:[title,status,buttons]);stack.orientation = .vertical;stack.alignment = .leading;stack.spacing=16;stack.frame=NSRect(x:26,y:25,width:398,height:150)
        window.contentView!.addSubview(stack);window.makeKeyAndOrderFront(nil);app.activate(ignoringOtherApps:true)
        do {
            try register();invoke(["status","--display"])
            Timer.scheduledTimer(withTimeInterval:8,repeats:true) { [weak self] _ in
                guard let self=self, self.window.isVisible, !self.working else { return }
                self.invoke(["status","--display"])
            }
        } catch {status.stringValue=error.localizedDescription}
    }
    @objc func connectFribench(){invoke(["login"])}
    @objc func uninstall() {
        guard !working else { return }
        let alert=NSAlert()
        alert.messageText="从这台 Mac 卸载 Connector？"
        alert.informativeText="将移除应用和登录时启动的后台。设备身份、项目和编程工具会话会保留。"
        alert.addButton(withTitle:"取消");alert.addButton(withTitle:"卸载")
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        working=true;login.isEnabled=false;update.isEnabled=false;selectTool.isEnabled=false;status.stringValue="正在卸载…"
        DispatchQueue.global().async {
            let result=run("/bin/sh",[data.appendingPathComponent("uninstall.sh").path])
            DispatchQueue.main.async {
                if result.0 == 0 { app.terminate(nil); return }
                self.status.stringValue=result.1.trimmingCharacters(in:.whitespacesAndNewlines)
                self.working=false;self.login.isEnabled = !self.connected;self.update.isEnabled=true;self.selectTool.isEnabled=true
            }
        }
    }
    @objc func check(){invoke(install ? ["update","--install"] : ["update"])}
    @objc func chooseTool() {
        let menu=NSMenu()
        let names=["claude":"Claude Code","opencode":"OpenCode","codex":"Codex CLI"]
        for id in missing {
            let item=menu.addItem(withTitle:names[id] ?? id,action:#selector(pickBinary(_:)),keyEquivalent:"")
            item.target=self;item.representedObject=id
        }
        menu.popUp(positioning:nil,at:NSPoint(x:0,y:selectTool.bounds.height),in:selectTool)
    }
    @objc func pickBinary(_ item:NSMenuItem) {
        guard let id=item.representedObject as? String else { return }
        let panel=NSOpenPanel()
        panel.title="选择 "+item.title+" 可执行文件"
        panel.canChooseDirectories=false
        guard panel.runModal() == .OK, let url=panel.url else { return }
        invoke(["configure",id,"--bin",url.path])
    }
    func invoke(_ args:[String]) {
        guard !working else { return }; working=true
        if args[0] != "status" { login.isEnabled=false;update.isEnabled=false;selectTool.isEnabled=false }
        DispatchQueue.global().async {
            let r=run(node,[cli]+args)
            DispatchQueue.main.async {
                self.working=false
                if args[0]=="status" {
                    let obj=(try? JSONSerialization.jsonObject(with:Data(r.1.utf8))) as? [String:Any]
                    self.connected=obj?["connected"] as? Bool == true
                    let tools=obj?["tools"] as? [[String:Any]] ?? []
                    self.missing=tools.filter { $0["installed"] as? Bool != true || $0["chooseExecutable"] as? Bool == true }.compactMap { $0["engine"] as? String }
                    self.selectTool.isHidden=self.missing.isEmpty
                    if !self.install {
                        self.status.stringValue=self.connected ? (tools.contains { $0["installed"] as? Bool == true } ? "已连接 · 手机可访问" : "已连接 · 等待电脑上的编程工具") : (obj?["needsLogin"] as? Bool == true ? "请登录 Fribench 连接这台 Mac" : "正在连接 Fribench…")
                    }
                } else if args[0]=="login" || args[0]=="configure" {
                    if r.0==0 {self.invoke(["status","--display"]);return}
                    self.status.stringValue=args[0]=="login" ? "登录未完成，请重试" : "无法使用这个文件，请选择工具的可执行文件。"
                }
                else {self.status.stringValue=r.1.trimmingCharacters(in:.whitespacesAndNewlines);self.install=r.0==0 && r.1.contains("可更新至");self.update.title=self.install ? "安装更新" : "检查更新"}
                self.login.title=self.connected ? "已登录 Fribench" : "登录 Fribench"
                self.login.isEnabled = !self.connected;self.update.isEnabled=self.connected;self.selectTool.isEnabled=true
            }
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
}
let settings=Settings()
app.delegate=settings;app.setActivationPolicy(.regular);app.run()
