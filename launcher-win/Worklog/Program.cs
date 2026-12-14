using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace Worklog.Window;

// One window per user session: a second start raises the first one's window and exits.
internal static class Program
{
    private const string MutexName = @"Local\WorklogWindow";
    private const string ShowEventName = @"Local\WorklogWindowShow";
    private const int AnyProcess = -1;

    [STAThread]
    private static void Main()
    {
        // every copy opens the event before the mutex, so a second copy always reaches the first one's event
        using var show = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
        using var single = new Mutex(true, MutexName, out var first);
        if (!first)
        {
            // the started copy may hand the foreground to the first one
            AllowSetForegroundWindow(AnyProcess);
            show.Set();
            return;
        }
        MainForm? form = null;
        try
        {
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (sender, e) =>
            {
                if (form != null && !form.IsDisposed && form.IsHandleCreated) form.ShowError(e.Exception);
                else MessageBox.Show("Ошибка окна Worklog: " + e.Exception.Message, "Worklog", MessageBoxButtons.OK, MessageBoxIcon.Error);
            };
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            form = new MainForm(show);
            Application.Run(form);
        }
        finally
        {
            form?.Dispose();
            single.ReleaseMutex();
        }
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(int processId);
}
