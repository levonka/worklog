import AppKit
import UserNotifications
import WebKit

let windowTitle = "Worklog"
let failureTitle = "Worklog не запустился"
let chromeBundleId = "com.google.Chrome"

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
  case ready(URL)
  case failed(String)
}

func permissionName(_ status: UNAuthorizationStatus) -> String {
  switch status {
  case .authorized, .provisional, .ephemeral: return "granted"
  case .denied: return "denied"
  default: return "default"
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
  var window: NSWindow!
  var webView: WKWebView?
  var appURL: URL?
  var titleObservation: NSKeyValueObservation?
  let notifications = UNUserNotificationCenter.current()

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    notifications.delegate = self
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = windowTitle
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

  // scripts/serve.sh of the clone the app was built from: the window address, or why the server did not start
  var serving = false

  func startServer() {
    guard !serving else { return }
    serving = true
    let root = Bundle.main.object(forInfoDictionaryKey: "WorklogRoot") as? String ?? ""
    let script = URL(fileURLWithPath: root).appendingPathComponent("scripts/serve.sh")
    guard !root.isEmpty, FileManager.default.fileExists(atPath: script.path) else {
      fail("Не найдена папка Worklog: \(root). Пересобери: npm run launcher")
      return
    }
    DispatchQueue.global().async {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: "/bin/zsh")
      process.arguments = [script.path]
      process.currentDirectoryURL = URL(fileURLWithPath: root)
      let output = Pipe()
      let errors = Pipe()
      process.standardOutput = output
      process.standardError = errors
      process.standardInput = FileHandle.nullDevice
      var result: Outcome
      do {
        try process.run()
        let out = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        let err = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        let line = out.trimmingCharacters(in: .whitespacesAndNewlines)
        if process.terminationStatus == 0, let url = URL(string: line), url.host != nil {
          result = .ready(url)
        } else {
          result = .failed(err.trimmingCharacters(in: .whitespacesAndNewlines))
        }
      } catch {
        result = .failed(error.localizedDescription)
      }
      DispatchQueue.main.async {
        self.serving = false
        switch result {
        case .ready(let url): if self.webView == nil { self.show(url) }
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
    if url.scheme == "http" || url.scheme == "https", let chrome = NSWorkspace.shared.urlForApplication(withBundleIdentifier: chromeBundleId) {
      NSWorkspace.shared.open([url], withApplicationAt: chrome, configuration: NSWorkspace.OpenConfiguration())
    } else {
      NSWorkspace.shared.open(url)
    }
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == "notify", let body = message.body as? [String: Any] else { return }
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
