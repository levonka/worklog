using System;
using System.Drawing;
using System.Windows.Forms;
using Worklog.Core;

namespace Worklog.Window;

// The page's Notification shown as a tray balloon (a toast on Windows 10 and 11); a click raises the window.
// The tray icon exists only while a notification is up.
internal sealed class Notifications : IDisposable
{
    // runs before the page's own scripts; the host takes the message only from the launcher's origin
    public const string Script = @"(() => {
  const webview = window.chrome && window.chrome.webview;
  if (!webview) return;
  class WorklogNotification {
    static permission = 'granted';
    static requestPermission(callback) {
      if (typeof callback === 'function') callback('granted');
      return Promise.resolve('granted');
    }
    constructor(title, options) {
      const opts = options || {};
      this.title = String(title);
      this.body = String(opts.body ?? '');
      this.tag = String(opts.tag ?? '');
      this.onclick = null;
      webview.postMessage({ type: 'notify', title: this.title, body: this.body, tag: this.tag });
    }
    close() {}
  }
  Object.defineProperty(window, 'Notification', { value: WorklogNotification, configurable: true, writable: true });
})();";

    private const int TimeoutMs = 10000;

    private readonly NotifyIcon icon;

    public Notifications(Icon appIcon, Action clicked)
    {
        icon = new NotifyIcon { Icon = appIcon, Text = "Worklog", Visible = false };
        icon.BalloonTipClicked += (sender, e) =>
        {
            icon.Visible = false;
            clicked();
        };
        icon.MouseClick += (sender, e) => clicked();
        icon.BalloonTipClosed += (sender, e) => icon.Visible = false;
    }

    public void Show(NotifyMessage message)
    {
        icon.Visible = true;
        icon.ShowBalloonTip(TimeoutMs, message.Title, message.Text, ToolTipIcon.None);
    }

    public void Dispose()
    {
        icon.Visible = false;
        icon.Dispose();
    }
}
