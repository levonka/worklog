using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using Worklog.Core;

namespace Worklog.Cli;

// The `worklog` command on Windows: runs cli/worklog.ts of app\current on the program's Node, no cmd.exe on the way.
// worklog-program.txt beside the exe names the program folder and the Node; the exit code is Node's, 1 when it cannot start.
internal static class Program
{
    private const string PointerName = "worklog-program.txt";
    private const string Fix = "откройте программу Worklog";
    private const int Failed = 1;

    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    private static int Main()
    {
        try
        {
            return Run();
        }
        catch (Exception error)
        {
            Say("Worklog: команда не выполнена: " + error.Message);
            return Failed;
        }
    }

    private static int Run()
    {
        var pointerFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, PointerName);
        var pointerText = ReadText(pointerFile);
        if (pointerText == null)
        {
            Say("Worklog: нет " + pointerFile + ", " + Fix);
            return Failed;
        }
        var pointer = ProgramPointer.Parse(pointerText);
        if (pointer == null)
        {
            Say("Worklog: в " + pointerFile + " нет строк home= и node=, " + Fix);
            return Failed;
        }
        var currentFile = CliCommand.CurrentFile(pointer.Home);
        var currentText = ReadText(currentFile);
        var version = currentText == null ? null : CliCommand.Version(currentText);
        if (version == null)
        {
            Say("Worklog: нет версии в " + currentFile + ", " + Fix);
            return Failed;
        }
        if (!File.Exists(pointer.Node))
        {
            Say("Worklog: нет " + pointer.Node + ", " + Fix);
            return Failed;
        }

        var info = new ProcessStartInfo
        {
            FileName = pointer.Node,
            Arguments = CliCommand.Arguments(CliCommand.Script(pointer.Home, version), Environment.GetCommandLineArgs().Skip(1)),
            UseShellExecute = false,
        };
        // set on this process, Node inherits them: info.Environment on .NET Framework throws on names that differ only in case (TMP and tmp of Git Bash)
        Environment.SetEnvironmentVariable("WORKLOG_INSTALL_MODE", "program");
        Environment.SetEnvironmentVariable("WORKLOG_HOME", pointer.Home);
        // the console's Ctrl+C reaches Node too: it decides when to end, the exe waits for it
        Console.CancelKeyPress += (sender, e) => e.Cancel = true;
        try
        {
            using var node = Process.Start(info);
            node.WaitForExit();
            return node.ExitCode;
        }
        catch (Win32Exception error)
        {
            Say("Worklog: не запустился " + pointer.Node + ": " + error.Message);
            return Failed;
        }
    }

    private static string? ReadText(string file)
    {
        try
        {
            return File.ReadAllText(file, Utf8);
        }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is NotSupportedException || error is ArgumentException)
        {
            return null;
        }
    }

    // a console gets the text in its own code page; a pipe (Git Bash, an agent) gets UTF-8
    private static void Say(string text)
    {
        if (!Console.IsErrorRedirected)
        {
            Console.Error.WriteLine(text);
            return;
        }
        var bytes = Utf8.GetBytes(text + "\n");
        using var stderr = Console.OpenStandardError();
        stderr.Write(bytes, 0, bytes.Length);
        stderr.Flush();
    }
}
