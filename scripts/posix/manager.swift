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
        let buttons=NSStackView(views:[login,update]);buttons.spacing=12
        let stack=NSStackView(views:[title,status,buttons]);stack.orientation = .vertical;stack.alignment = .leading;stack.spacing=16;stack.frame=NSRect(x:26,y:25,width:398,height:150)
        window.contentView!.addSubview(stack);window.makeKeyAndOrderFront(nil);app.activate(ignoringOtherApps:true)
        do {try register();invoke(["status"])}catch {status.stringValue=error.localizedDescription}
    }
    @objc func connectFribench(){invoke(["login"])}
    @objc func uninstall() {
        let alert=NSAlert()
        alert.messageText="从这台 Mac 卸载 Connector？"
        alert.informativeText="将移除应用和登录时启动的后台。设备身份、项目和编程工具会话会保留。"
        alert.addButton(withTitle:"取消");alert.addButton(withTitle:"卸载")
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        login.isEnabled=false;update.isEnabled=false;status.stringValue="正在卸载…"
        DispatchQueue.global().async {
            let result=run("/bin/sh",[data.appendingPathComponent("uninstall.sh").path])
            DispatchQueue.main.async {
                if result.0 == 0 { app.terminate(nil); return }
                self.status.stringValue=result.1.trimmingCharacters(in:.whitespacesAndNewlines)
                self.login.isEnabled=true;self.update.isEnabled=true
            }
        }
    }
    @objc func check(){invoke(install ? ["update","--install"] : ["update"])}
    func invoke(_ args:[String]) {
        login.isEnabled=false;update.isEnabled=false
        DispatchQueue.global().async {
            let r=run(node,[cli]+args)
            DispatchQueue.main.async {
                if args[0]=="status" {
                    let obj=(try? JSONSerialization.jsonObject(with:Data(r.1.utf8))) as? [String:Any]
                    self.status.stringValue=obj?["connected"] as? Bool == true ? "已连接 · 手机可访问" : "请登录 Fribench 连接这台 Mac"
                } else if args[0]=="login" {self.status.stringValue=r.0==0 ? "已连接 · 手机可访问" : "登录未完成，请重试"}
                else {self.status.stringValue=r.1.trimmingCharacters(in:.whitespacesAndNewlines);self.install=r.0==0 && r.1.contains("可更新至");self.update.title=self.install ? "安装更新" : "检查更新"}
                self.login.isEnabled=true;self.update.isEnabled=true
            }
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
}
let settings=Settings()
app.delegate=settings;app.setActivationPolicy(.regular);app.run()
