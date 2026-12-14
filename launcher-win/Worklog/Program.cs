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
        try
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using var form = new MainForm(show);
            Application.Run(form);
        }
        finally
        {
            single.ReleaseMutex();
        }
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AllowSetForegroundWindow(int processId);
}
