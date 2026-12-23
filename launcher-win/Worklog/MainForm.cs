using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Worklog.Core;

namespace Worklog.Window;

// The program's window: starts the server through the bundled launcher and shows its page in WebView2.
internal sealed class MainForm : Form
{
    private const string WindowTitle = "Worklog";
    private const string FailureTitle = "Worklog не запустился";
    private const string RuntimeMissing = "Не найден Microsoft Edge WebView2 Runtime";
    private const string RuntimeUrl = "https://developer.microsoft.com/microsoft-edge/webview2/";
    private const string AppUrlOverride = "WORKLOG_APP_URL";
    private const int WmSysCommand = 0x0112;
    private const int AboutCommand = 0x1000;
    private const int ExitCommand = 0x1010;
    private const int DwmUseImmersiveDarkMode = 20;
    private const int DwmCaptionColor = 35;
    private const uint MfString = 0x0000;
    private const uint MfSeparator = 0x0800;

    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    private readonly EventWaitHandle showSignal;
    private readonly string? appUrlOverride;
    private readonly string installDir;
    private readonly string programHome;
    private readonly string shellVersion;
    private readonly Notifications notifications;
    private readonly TableLayoutPanel statusPanel;
    private readonly Label statusTitle;
    private readonly TextBox statusDetails;
    private readonly LinkLabel runtimeLink;
    private readonly Button retryButton;
    private WebView2? webView;
    private string appUrl = "";
    private bool linksInChrome;
    private bool serving;
    private Action? retry;
    private FormWindowState shownState = FormWindowState.Normal;

    public MainForm(EventWaitHandle showSignal)
    {
        this.showSignal = showSignal;
        var overrideUrl = Environment.GetEnvironmentVariable(AppUrlOverride);
        appUrlOverride = overrideUrl != null && Uri.IsWellFormedUriString(overrideUrl, UriKind.Absolute) ? overrideUrl : null;
        installDir = Path.GetDirectoryName(Application.ExecutablePath) ?? AppDomain.CurrentDomain.BaseDirectory;
        programHome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Worklog");
        shellVersion = typeof(MainForm).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "";

        Text = WindowTitle;
        Icon = LoadIcon();
        MinimumSize = new Size(WindowPlacement.MinWidth, WindowPlacement.MinHeight);
        notifications = new Notifications(new Icon(Icon, SystemInformation.SmallIconSize), RaiseWindow);

        statusTitle = new Label { AutoSize = true, Font = new Font(Font.FontFamily, 12f), Margin = new Padding(0, 0, 0, 12) };
        statusDetails = new TextBox
        {
            Multiline = true,
            ReadOnly = true,
            BorderStyle = BorderStyle.None,
            ScrollBars = ScrollBars.Vertical,
            BackColor = SystemColors.Control,
            Dock = DockStyle.Fill,
            TabStop = false,
        };
        runtimeLink = new LinkLabel { AutoSize = true, Text = RuntimeUrl, Margin = new Padding(0, 12, 0, 0) };
        runtimeLink.LinkClicked += (sender, e) => OpenOutside(LinkTargets.Decide("", RuntimeUrl, false));
        retryButton = new Button { AutoSize = true, Text = "Попробовать снова", Margin = new Padding(0, 12, 0, 0) };
        retryButton.Click += (sender, e) => retry?.Invoke();
        statusPanel = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4, Padding = new Padding(32) };
        statusPanel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        for (var row = 0; row < 4; row++) statusPanel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        statusPanel.Controls.Add(statusTitle, 0, 0);
        statusPanel.Controls.Add(statusDetails, 0, 1);
        statusPanel.Controls.Add(runtimeLink, 0, 2);
        statusPanel.Controls.Add(retryButton, 0, 3);
        Controls.Add(statusPanel);
        ShowStatus("Запускаю Worklog…", null, false, null);

        RestorePlacement();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        var menu = GetSystemMenu(Handle, false);
        if (menu == IntPtr.Zero) return;
        AppendMenuW(menu, MfSeparator, UIntPtr.Zero, null);
        AppendMenuW(menu, MfString, new UIntPtr(AboutCommand), "О программе");
        AppendMenuW(menu, MfString, new UIntPtr(ExitCommand), "Выход");
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WmSysCommand)
        {
            var command = (int)(m.WParam.ToInt64() & 0xFFF0);
            if (command == AboutCommand)
            {
                BeginInvoke(new Action(ShowAbout));
                return;
            }
            if (command == ExitCommand)
            {
                Close();
                return;
            }
        }
        base.WndProc(ref m);
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        new Thread(WaitForShowSignals) { IsBackground = true, Name = "Worklog show signal" }.Start();
        if (appUrlOverride != null) ShowPage(appUrlOverride);
        else StartServer();
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (WindowState != FormWindowState.Minimized) shownState = WindowState;
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        SavePlacement();
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) notifications.Dispose();
        base.Dispose(disposing);
    }

    private static Icon LoadIcon()
    {
        try
        {
            using var stream = typeof(MainForm).Assembly.GetManifestResourceStream("Worklog.icon.ico");
            if (stream != null) return new Icon(stream);
        }
        catch (Exception error) when (error is ArgumentException || error is Win32Exception)
        {
        }
        return Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
    }

    // a second start of the program: show this window; it also brings back a server that went down
    private void WaitForShowSignals()
    {
        while (true)
        {
            try
            {
                showSignal.WaitOne();
                BeginInvoke(new Action(() =>
                {
                    RaiseWindow();
                    if (appUrlOverride == null) StartServer();
                }));
            }
            catch (Exception error) when (error is InvalidOperationException || error is ObjectDisposedException)
            {
                return;
            }
        }
    }

    private void RaiseWindow()
    {
        if (IsDisposed) return;
        if (WindowState == FormWindowState.Minimized) WindowState = shownState;
        Show();
        Activate();
    }

    private async void StartServer()
    {
        if (serving) return;
        var node = Path.Combine(installDir, "node", "node.exe");
        var content = Path.Combine(installDir, "content");
        var launcher = Path.Combine(content, "server", "program-launch-main.ts");
        if (shellVersion.Length == 0 || !File.Exists(node) || !File.Exists(launcher))
        {
            Fail("Программа Worklog повреждена: внутри нет Node, запускальщика или версии. Установи Worklog заново", null);
            return;
        }
        serving = true;
        if (webView == null) ShowStatus("Запускаю Worklog…", null, false, null);
        var arguments = CommandLine.Join(new[] { launcher, "--bundled", content, "--shell-version", shellVersion, "--shell-bin", Path.Combine(installDir, "bin") });
        ServerOutcome outcome;
        try
        {
            outcome = await ServerStart.RunAsync(node, arguments, installDir);
        }
        finally
        {
            serving = false;
        }
        if (IsDisposed) return;
        if (outcome.Answer == null)
        {
            Fail(outcome.Reason, StartServer);
            return;
        }
        linksInChrome = outcome.Answer.LinksInChrome;
        if (webView == null) ShowPage(outcome.Answer.Url);
    }

    // with the page open the failure is a message only: the page shows the lost connection itself
    private void Fail(string reason, Action? again)
    {
        if (webView != null)
        {
            MessageBox.Show(this, reason, FailureTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        ShowStatus(FailureTitle, reason, false, again);
    }

    // an exception nobody caught on the window's thread: said in the window, never the default WinForms dialog
    public void ShowError(Exception error)
    {
        var overrideUrl = appUrlOverride;
        Action again = overrideUrl != null ? () => ShowPage(overrideUrl) : StartServer;
        Fail("Ошибка окна Worklog: " + error.Message, again);
    }

    private void ShowStatus(string title, string? details, bool runtimeHelp, Action? again)
    {
        var waiting = details == null && !runtimeHelp && again == null;
        statusPanel.SuspendLayout();
        statusPanel.RowStyles[0] = waiting ? new RowStyle(SizeType.Percent, 100) : new RowStyle(SizeType.AutoSize);
        statusPanel.RowStyles[1] = waiting ? new RowStyle(SizeType.AutoSize) : new RowStyle(SizeType.Percent, 100);
        statusTitle.Anchor = waiting ? AnchorStyles.None : AnchorStyles.Left | AnchorStyles.Top;
        statusTitle.Text = title;
        statusDetails.Text = (details ?? "").Replace("\r\n", "\n").Replace("\n", "\r\n");
        statusDetails.Visible = details != null;
        runtimeLink.Visible = runtimeHelp;
        retry = again;
        retryButton.Visible = again != null;
        statusPanel.ResumeLayout();
        statusPanel.Visible = true;
        statusPanel.BringToFront();
    }

    private async void ShowPage(string url)
    {
        if (webView != null) return;
        // also hides the retry button: a second click must not make a second control
        ShowStatus("Запускаю Worklog…", null, false, null);
        appUrl = url;
        var view = new WebView2 { Dock = DockStyle.Fill };
        webView = view;
        Controls.Add(view);
        statusPanel.BringToFront();
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(programHome, "shell", "webview"));
            await view.EnsureCoreWebView2Async(environment);
            var core = view.CoreWebView2;
            core.Settings.UserAgent += " WorklogApp";
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Notifications.Script);
            core.NavigationStarting += OnNavigationStarting;
            core.NewWindowRequested += OnNewWindowRequested;
            core.WebMessageReceived += OnWebMessageReceived;
            core.DocumentTitleChanged += (sender, e) =>
            {
                if (!string.IsNullOrWhiteSpace(core.DocumentTitle)) Text = core.DocumentTitle;
            };
            core.Navigate(url);
            statusPanel.Visible = false;
            view.BringToFront();
            view.Focus();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            DropPage(view);
            ShowStatus(RuntimeMissing, "Окну Worklog нужен Microsoft Edge WebView2 Runtime. Установи его со страницы Microsoft и нажми «Попробовать снова».", true, () => ShowPage(url));
        }
        catch (Exception error)
        {
            DropPage(view);
            ShowStatus(FailureTitle, "Окно не открыло страницу Worklog: " + error.Message, false, () => ShowPage(url));
        }
    }

    private void DropPage(WebView2 view)
    {
        if (webView == view) webView = null;
        Controls.Remove(view);
        view.Dispose();
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        var decision = LinkTargets.Decide(appUrl, e.Uri, linksInChrome);
        if (decision.Target == LinkTarget.SameOrigin) return;
        e.Cancel = true;
        OpenLater(decision);
    }

    // target="_blank" and window.open
    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        OpenLater(LinkTargets.DecideNewWindow(appUrl, e.Uri, linksInChrome));
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!LinkTargets.SameOrigin(appUrl, e.Source)) return;
        var message = NotifyMessage.Parse(e.WebMessageAsJson);
        if (message != null)
        {
            notifications.Show(message);
            return;
        }
        var titleBar = TitleBarMessage.Parse(e.WebMessageAsJson);
        if (titleBar != null) PaintTitleBar(titleBar);
    }

    // Windows 11 only: Windows 10 refuses the colour and keeps its ordinary title, so the results are not checked
    private void PaintTitleBar(TitleBarMessage message)
    {
        var dark = message.Dark ? 1 : 0;
        DwmSetWindowAttribute(Handle, DwmUseImmersiveDarkMode, ref dark, sizeof(int));
        var color = message.ColorRef;
        DwmSetWindowAttribute(Handle, DwmCaptionColor, ref color, sizeof(int));
    }

    // out of the WebView2 event: a shell call or a question must not block its handler
    private void OpenLater(LinkDecision decision)
    {
        if (decision.Target == LinkTarget.Ignore || decision.Target == LinkTarget.SameOrigin) return;
        BeginInvoke(new Action(() => OpenOutside(decision)));
    }

    private void OpenOutside(LinkDecision decision)
    {
        var url = decision.Url;
        if (decision.Target == LinkTarget.Ask)
        {
            var answer = MessageBox.Show(this, "Открыть ссылку «" + decision.Scheme + ":» во внешней программе?", WindowTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
        }
        try
        {
            switch (decision.Target)
            {
                case LinkTarget.Chrome:
                    var chrome = FindChrome();
                    if (chrome == null) goto case LinkTarget.Browser;
                    Process.Start(new ProcessStartInfo(chrome, CommandLine.Join(new[] { url })) { UseShellExecute = false })?.Dispose();
                    return;
                case LinkTarget.Browser:
                case LinkTarget.System:
                case LinkTarget.Ask:
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose();
                    return;
            }
        }
        catch (Exception error) when (error is Win32Exception || error is InvalidOperationException || error is FileNotFoundException)
        {
            // no handler for the scheme: nothing opens, as on the mac
        }
    }

    private static string? FindChrome()
    {
        foreach (var variable in new[] { "ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA" })
        {
            var root = Environment.GetEnvironmentVariable(variable);
            if (string.IsNullOrEmpty(root)) continue;
            var path = Path.Combine(root, "Google", "Chrome", "Application", "chrome.exe");
            if (File.Exists(path)) return path;
        }
        return null;
    }

    private void ShowAbout()
    {
        var content = ContentVersion() ?? "неизвестна";
        var shell = shellVersion.Length > 0 ? shellVersion : "неизвестна";
        MessageBox.Show(this, "Worklog\r\n\r\nВерсия программы: " + shell + "\r\nВерсия содержимого: " + content, "О программе", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private string? ContentVersion()
    {
        try
        {
            return CliCommand.Version(File.ReadAllText(CliCommand.CurrentFile(programHome), Utf8));
        }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
        {
            return null;
        }
    }

    private string PlacementFile => Path.Combine(programHome, "shell", "window.txt");

    // a placement off every screen (a monitor gone) falls back to the default size in the middle of the primary screen
    private void RestorePlacement()
    {
        StartPosition = FormStartPosition.Manual;
        WindowPlacement? placement = null;
        try
        {
            placement = WindowPlacement.Parse(File.ReadAllText(PlacementFile, Utf8));
        }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
        {
        }
        var areas = Screen.AllScreens.Select(screen => screen.WorkingArea).ToArray();
        var saved = placement == null ? Rectangle.Empty : new Rectangle(placement.X, placement.Y, placement.Width, placement.Height);
        var primary = Screen.PrimaryScreen?.WorkingArea ?? areas.FirstOrDefault();
        Bounds = placement != null && ScreenFit.Visible(saved, areas)
            ? saved
            : ScreenFit.Centered(primary, ScreenFit.DefaultWidth, ScreenFit.DefaultHeight);
        if (placement != null && placement.Maximized) WindowState = FormWindowState.Maximized;
    }

    private void SavePlacement()
    {
        var bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        var maximized = WindowState == FormWindowState.Maximized || (WindowState == FormWindowState.Minimized && shownState == FormWindowState.Maximized);
        try
        {
            Directory.CreateDirectory(Path.Combine(programHome, "shell"));
            File.WriteAllText(PlacementFile, WindowPlacement.Format(bounds.X, bounds.Y, bounds.Width, bounds.Height, maximized), Utf8);
        }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
        {
        }
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    [DllImport("user32.dll")]
    private static extern IntPtr GetSystemMenu(IntPtr window, [MarshalAs(UnmanagedType.Bool)] bool revert);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AppendMenuW(IntPtr menu, uint flags, UIntPtr id, string? text);
}
