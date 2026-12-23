import AppKit
import UserNotifications
import WebKit

let windowTitle = "Worklog"
let failureTitle = "Worklog не запустился"
let chromeBundleId = "com.google.Chrome"
// the program built by build-launcher.sh --program; anything else is a clone's app
let isProgram = Bundle.main.object(forInfoDictionaryKey: "WorklogMode") as? String == "program"

// the page's Notification, backed by macOS notifications; PERMISSION is filled in before the page loads
let notificationScript = """
(() => {
  const handlers = window.webkit.messageHandlers;
  class WorklogNotification {
    static permission = 'PERMISSION';
    static async requestPermission() {
      const result = await handlers.notifyPermission.postMessage(null);
      WorklogNotification.permission = result;
      return result;
    }
    constructor(title, options = {}) {
      this.onclick = null;
      handlers.notify.postMessage({ title: String(title), body: String(options.body ?? ''), tag: String(options.tag ?? '') });
    }
    close() {}
  }
  Object.defineProperty(window, 'Notification', { value: WorklogNotification, configurable: true, writable: true });
})();
"""

enum Outcome {
  case ready(URL, linksInChrome: Bool)
  case failed(String)
}

// what the window runs: the clone's scripts/serve.sh, or the program's launcher on its bundled Node
struct Launch {
  let executable: URL
  let arguments: [String]
  let directory: URL?
}

// serve.sh prints the address; the program's launcher one line {"url": …, "links": "system" | "chrome"}
func readyOutcome(_ line: String) -> Outcome? {
  if !isProgram {
    guard let url = URL(string: line), url.host != nil else { return nil }
    return .ready(url, linksInChrome: true)
  }
  guard let data = line.data(using: .utf8),
        let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let address = answer["url"] as? String, let url = URL(string: address), url.host != nil else { return nil }
  return .ready(url, linksInChrome: answer["links"] as? String == "chrome")
}

struct LaunchError: Error {
  let reason: String
}

func permissionName(_ status: UNAuthorizationStatus) -> String {
  switch status {
  case .authorized, .provisional, .ephemeral: return "granted"
  case .denied: return "denied"
  default: return "default"
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate, NSWindowDelegate {
  var window: NSWindow!
  var webView: WKWebView?
  var appURL: URL?
  var titleObservation: NSKeyValueObservation?
  // the page's top bar stands in the title's place; false: the ordinary title
  var titleHidden = false
  // the page being loaded has said it has a top bar
  var barAnnounced = false
  var lastCrash = Date.distantPast
  // the clone opens links in Chrome; the program as its launcher says
  var linksInChrome = !isProgram
  let notifications = UNUserNotificationCenter.current()

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    notifications.delegate = self
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = windowTitle
    window.delegate = self
    if !window.setFrameUsingName("WorklogWindow") { window.center() }
    window.setFrameAutosaveName("WorklogWindow")
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    if let override = ProcessInfo.processInfo.environment["WORKLOG_APP_URL"], let url = URL(string: override) {
      show(url)
    } else {
      startServer()
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  // a click on the icon also brings back a server that went down; the open page reconnects by itself
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    if webView != nil, ProcessInfo.processInfo.environment["WORKLOG_APP_URL"] == nil { startServer() }
    return true
  }

  // scripts/serve.sh of the clone the app was built from
  func cloneLaunch() -> Result<Launch, LaunchError> {
    let root = Bundle.main.object(forInfoDictionaryKey: "WorklogRoot") as? String ?? ""
    let script = URL(fileURLWithPath: root).appendingPathComponent("scripts/serve.sh")
    guard !root.isEmpty, FileManager.default.fileExists(atPath: script.path) else {
      return .failure(LaunchError(reason: "Не найдена папка Worklog: \(root). Пересобери: npm run launcher"))
    }
    return .success(Launch(executable: URL(fileURLWithPath: "/bin/zsh"), arguments: [script.path], directory: URL(fileURLWithPath: root)))
  }

  // the bundled Node runs the bundled launcher, in the app's environment (WORKLOG_* pass through);
  // it may wait minutes for a lock or an update, so no timeout here
  func programLaunch() -> Result<Launch, LaunchError> {
    let resources = Bundle.main.resourceURL ?? Bundle.main.bundleURL.appendingPathComponent("Contents/Resources")
    let node = resources.appendingPathComponent("node/bin/node")
    let content = resources.appendingPathComponent("content")
    let launcher = content.appendingPathComponent("server/program-launch-main.ts")
    let version = Bundle.main.object(forInfoDictionaryKey: "WorklogShellVersion") as? String ?? ""
    guard !version.isEmpty, FileManager.default.isExecutableFile(atPath: node.path), FileManager.default.fileExists(atPath: launcher.path) else {
      return .failure(LaunchError(reason: "Программа Worklog повреждена: внутри нет Node, запускальщика или версии. Скачай Worklog заново"))
    }
    return .success(Launch(executable: node, arguments: [launcher.path, "--bundled", content.path, "--shell-version", version], directory: nil))
  }

  // the window address, or why the server did not start
  var serving = false

  func startServer() {
    guard !serving else { return }
    let launch: Launch
    switch isProgram ? programLaunch() : cloneLaunch() {
    case .success(let ready): launch = ready
    case .failure(let error):
      fail(error.reason)
      return
    }
    serving = true
    DispatchQueue.global().async {
      let process = Process()
      process.executableURL = launch.executable
      process.arguments = launch.arguments
      if let directory = launch.directory { process.currentDirectoryURL = directory }
      let output = Pipe()
      let errors = Pipe()
      process.standardOutput = output
      process.standardError = errors
      process.standardInput = FileHandle.nullDevice
      var result: Outcome
      do {
        try process.run()
        // stderr on its own queue: a full stderr pipe must not stall the child while stdout is read
        let errorsRead = DispatchGroup()
        var errorData = Data()
        DispatchQueue.global().async(group: errorsRead) { errorData = errors.fileHandleForReading.readDataToEndOfFile() }
        let out = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        errorsRead.wait()
        let err = String(decoding: errorData, as: UTF8.self)
        process.waitUntilExit()
        let line = out.trimmingCharacters(in: .whitespacesAndNewlines)
        let reason = err.trimmingCharacters(in: .whitespacesAndNewlines)
        if process.terminationStatus == 0, let ready = readyOutcome(line) {
          result = ready
        } else if isProgram, reason.isEmpty {
          result = .failed("Запускальщик Worklog не дал адреса окна (код \(process.terminationStatus))\(line.isEmpty ? "" : ": \(line)")")
        } else {
          result = .failed(reason)
        }
      } catch {
        result = .failed(error.localizedDescription)
      }
      DispatchQueue.main.async {
        self.serving = false
        switch result {
        case .ready(let url, let linksInChrome):
          self.linksInChrome = linksInChrome
          if self.webView == nil { self.show(url) }
        case .failed(let reason): self.fail(reason)
        }
      }
    }
  }

  func fail(_ reason: String) {
    let alert = NSAlert()
    alert.messageText = failureTitle
    alert.informativeText = reason
    alert.runModal()
    // an open window stays: the page shows the lost connection itself
    if webView == nil { NSApp.terminate(nil) }
  }

  func show(_ url: URL) {
    appURL = url
    notifications.getNotificationSettings { settings in
      let permission = permissionName(settings.authorizationStatus)
      DispatchQueue.main.async { self.load(url, permission: permission) }
    }
  }

  func load(_ url: URL, permission: String) {
    let config = WKWebViewConfiguration()
    config.applicationNameForUserAgent = "WorklogApp"
    config.preferences.setValue(true, forKey: "developerExtrasEnabled")
    let script = notificationScript.replacingOccurrences(of: "PERMISSION", with: permission)
    config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    config.userContentController.add(self, name: "notify")
    config.userContentController.add(self, name: "titleBar")
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "notifyPermission")
    let webView = WKWebView(frame: .zero, configuration: config)
    webView.isInspectable = true
    webView.uiDelegate = self
    webView.navigationDelegate = self
    window.contentView = webView
    titleObservation = webView.observe(\.title, options: .new) { [weak self] view, _ in
      if let title = view.title, !title.isEmpty { self?.window.title = title }
    }
    self.webView = webView
    webView.load(URLRequest(url: url))
  }

  func sameOrigin(_ url: URL) -> Bool {
    guard let appURL else { return false }
    return url.scheme == appURL.scheme && url.host == appURL.host && url.port == appURL.port
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = navigationAction.request.url, let scheme = url.scheme else { return decisionHandler(.allow) }
    if sameOrigin(url) || ["about", "blob", "data"].contains(scheme) { return decisionHandler(.allow) }
    openOutside(url)
    decisionHandler(.cancel)
  }

  // target="_blank" and window.open
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = navigationAction.request.url { openOutside(url) }
    return nil
  }

  // <input type="file">: without this WebKit acts as if the panel was cancelled
  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.canChooseFiles = true
    panel.beginSheetModal(for: window) { response in
      completionHandler(response == .OK ? panel.urls : nil)
    }
  }

  func openOutside(_ url: URL) {
    if linksInChrome, url.scheme == "http" || url.scheme == "https", let chrome = NSWorkspace.shared.urlForApplication(withBundleIdentifier: chromeBundleId) {
      NSWorkspace.shared.open([url], withApplicationAt: chrome, configuration: NSWorkspace.OpenConfiguration())
    } else {
      NSWorkspace.shared.open(url)
    }
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any] else { return }
    if message.name == "titleBar" {
      guard message.frameInfo.isMainFrame, let page = message.frameInfo.request.url, sameOrigin(page) else { return }
      return titleBar(body["kind"] as? String)
    }
    guard message.name == "notify" else { return }
    let content = UNMutableNotificationContent()
    content.title = body["title"] as? String ?? ""
    content.body = body["body"] as? String ?? ""
    content.sound = .default
    let tag = body["tag"] as? String ?? ""
    notifications.add(UNNotificationRequest(identifier: tag.isEmpty ? UUID().uuidString : tag, content: content, trigger: nil))
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
    notifications.getNotificationSettings { settings in
      if settings.authorizationStatus != .notDetermined {
        let permission = permissionName(settings.authorizationStatus)
        DispatchQueue.main.async { replyHandler(permission, nil) }
        return
      }
      self.notifications.requestAuthorization(options: [.alert, .sound]) { granted, _ in
        DispatchQueue.main.async { replyHandler(granted ? "granted" : "denied", nil) }
      }
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .sound])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    DispatchQueue.main.async {
      NSApp.activate(ignoringOtherApps: true)
      self.window.makeKeyAndOrderFront(nil)
      completionHandler()
    }
  }

  // web/src/app/core/window-shell.ts sends these; a page without the bar sends none and keeps the ordinary title
  func titleBar(_ kind: String?) {
    switch kind {
    case "bar":
      barAnnounced = true
      hideTitle(true)
    case "drag":
      // the message is late: by now the button may be up, and the window would stick to the pointer
      guard titleHidden, NSEvent.pressedMouseButtons & 1 == 1,
            let press = NSEvent.mouseEvent(with: .leftMouseDown, location: window.mouseLocationOutsideOfEventStream, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) else { return }
      window.performDrag(with: press)
    case "zoom":
      guard titleHidden else { return }
      switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
      case "Minimize": window.performMiniaturize(nil)
      case "None": break
      default: window.performZoom(nil)
      }
    default: break
    }
  }

  func hideTitle(_ hidden: Bool) {
    if hidden != titleHidden {
      titleHidden = hidden
      // the style change alone would take the title's height off the window, on every start
      let frame = window.frame
      let fullScreen = window.styleMask.contains(.fullScreen)
      if hidden { window.styleMask.insert(.fullSizeContentView) } else { window.styleMask.remove(.fullSizeContentView) }
      window.titlebarAppearsTransparent = hidden
      window.titleVisibility = hidden ? .hidden : .visible
      window.titlebarSeparatorStyle = hidden ? .none : .automatic
      placeWindowButtons(fullScreen: fullScreen)
      if !fullScreen { window.setFrame(frame, display: true) }
    }
    tellWindowButtons(fullScreen: window.styleMask.contains(.fullScreen))
  }

  // an empty compact toolbar makes the title 40 px tall, as the page's bar, and centres the window's buttons in it;
  // on the full screen it would lie over the page
  func placeWindowButtons(fullScreen: Bool) {
    if titleHidden, !fullScreen {
      window.toolbar = NSToolbar()
      window.toolbarStyle = .unifiedCompact
    } else {
      window.toolbar = nil
    }
  }

  func tellWindowButtons(fullScreen: Bool) {
    var width: CGFloat = 0
    if titleHidden, !fullScreen, let last = window.standardWindowButton(.zoomButton) {
      window.layoutIfNeeded()
      width = last.convert(last.bounds, to: nil).maxX.rounded(.up)
    }
    webView?.evaluateJavaScript("document.documentElement.style.setProperty('--wl-window-buttons', '\(Int(width))px')")
  }

  func windowWillEnterFullScreen(_ notification: Notification) {
    placeWindowButtons(fullScreen: true)
    tellWindowButtons(fullScreen: true)
  }

  func windowDidExitFullScreen(_ notification: Notification) {
    placeWindowButtons(fullScreen: false)
    tellWindowButtons(fullScreen: false)
  }

  func windowDidFailToEnterFullScreen(_ window: NSWindow) {
    placeWindowButtons(fullScreen: false)
    tellWindowButtons(fullScreen: false)
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { barAnnounced = false }

  // the bar speaks before the page has loaded: silence means a page without it
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if !barAnnounced { hideTitle(false) }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if !barAnnounced { hideTitle(false) }
  }

  // one reload at a time: a page that crashes again right away stays blank until ⌘R, under the ordinary title
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    hideTitle(false)
    guard Date().timeIntervalSince(lastCrash) > 10 else { return }
    lastCrash = Date()
    webView.reload()
  }

  @objc func reload(_ sender: Any?) { webView?.reload() }

  func buildMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem()
    main.addItem(appItem)
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "Скрыть Worklog", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Завершить Worklog", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu

    let editItem = NSMenuItem()
    main.addItem(editItem)
    let edit = NSMenu(title: "Правка")
    edit.addItem(withTitle: "Отменить", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Повторить", action: Selector(("redo:")), keyEquivalent: "z").keyEquivalentModifierMask = [.command, .shift]
    edit.addItem(.separator())
    edit.addItem(withTitle: "Вырезать", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Скопировать", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Вставить", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Выбрать всё", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit

    let viewItem = NSMenuItem()
    main.addItem(viewItem)
    let view = NSMenu(title: "Вид")
    view.addItem(withTitle: "Перезагрузить", action: #selector(reload(_:)), keyEquivalent: "r")
    viewItem.submenu = view

    let windowItem = NSMenuItem()
    main.addItem(windowItem)
    let windowMenu = NSMenu(title: "Окно")
    windowMenu.addItem(withTitle: "Свернуть", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
    // ⌘W is the page's: it closes a Worklog tab, as in Chrome
    windowMenu.addItem(withTitle: "Закрыть окно", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w").keyEquivalentModifierMask = [.command, .shift]
    windowItem.submenu = windowMenu
    NSApp.windowsMenu = windowMenu
    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
