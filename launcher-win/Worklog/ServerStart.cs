using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Worklog.Core;

namespace Worklog.Window;

// The launcher's result: the window address, or why there is none.
internal sealed class ServerOutcome
{
    private ServerOutcome(LaunchAnswer? answer, string reason)
    {
        Answer = answer;
        Reason = reason;
    }

    public LaunchAnswer? Answer { get; }

    public string Reason { get; }

    public static ServerOutcome Ready(LaunchAnswer answer) => new ServerOutcome(answer, "");

    public static ServerOutcome Failed(string reason) => new ServerOutcome(null, reason);
}

// Runs program-launch-main.ts on the bundled Node and reads its one line. The launcher may wait minutes
// for a lock or an update, so there is no timeout; the server it starts is detached and may keep the pipes open.
internal static class ServerStart
{
    private const int TailLines = 20;
    private static readonly TimeSpan StreamGrace = TimeSpan.FromSeconds(2);
    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    public static Task<ServerOutcome> RunAsync(string node, string arguments, string directory)
    {
        var done = new TaskCompletionSource<ServerOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        var gate = new object();
        string? firstLine = null;
        var errors = new Queue<string>();
        var lineSeen = new ManualResetEvent(false);
        var outputEnded = new ManualResetEvent(false);
        var errorsEnded = new ManualResetEvent(false);
        var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = node,
                Arguments = arguments,
                WorkingDirectory = directory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Utf8,
                StandardErrorEncoding = Utf8,
            },
            EnableRaisingEvents = true,
        };
        process.OutputDataReceived += (sender, e) =>
        {
            if (e.Data == null)
            {
                outputEnded.Set();
                return;
            }
            lock (gate)
            {
                if (firstLine != null || e.Data.Trim().Length == 0) return;
                firstLine = e.Data.Trim();
            }
            lineSeen.Set();
        };
        process.ErrorDataReceived += (sender, e) =>
        {
            if (e.Data == null)
            {
                errorsEnded.Set();
                return;
            }
            lock (gate)
            {
                errors.Enqueue(e.Data);
                while (errors.Count > TailLines) errors.Dequeue();
            }
        };
        process.Exited += (sender, e) => Task.Run(() =>
        {
            try
            {
                var code = process.ExitCode;
                // the line is usually in already; the pipes' end may never come while the server holds them
                WaitHandle.WaitAny(new WaitHandle[] { lineSeen, outputEnded }, StreamGrace);
                string? line;
                lock (gate) line = firstLine;
                var answer = code == 0 && line != null ? LaunchAnswer.Parse(line) : null;
                if (answer != null)
                {
                    done.TrySetResult(ServerOutcome.Ready(answer));
                    return;
                }
                errorsEnded.WaitOne(StreamGrace);
                string[] tail;
                lock (gate) tail = errors.ToArray();
                done.TrySetResult(ServerOutcome.Failed(LaunchFailure.Reason(code, line, tail)));
            }
            catch (Exception error)
            {
                done.TrySetResult(ServerOutcome.Failed("Запускальщик Worklog не ответил: " + error.Message));
            }
            finally
            {
                process.Dispose();
            }
        });

        try
        {
            process.Start();
        }
        catch (Exception error) when (error is Win32Exception || error is InvalidOperationException)
        {
            process.Dispose();
            return Task.FromResult(ServerOutcome.Failed("Не удалось запустить Node (" + node + "): " + error.Message));
        }
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        // an empty stdin, like /dev/null on the mac
        process.StandardInput.Close();
        return done.Task;
    }
}
