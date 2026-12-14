using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace Worklog.Core;

// What the window says when the launcher gave no address: its stderr, or its exit code and stdout line.
public static class LaunchFailure
{
    private const int MaxLine = 300;

    public static string Reason(int exitCode, string? line, IEnumerable<string> errorLines)
    {
        var errors = string.Join("\r\n", errorLines.Select(l => l.TrimEnd()).SkipWhile(l => l.Length == 0).Reverse().SkipWhile(l => l.Length == 0).Reverse());
        if (errors.Length > 0) return errors;
        var reason = "Запускальщик Worklog не дал адреса окна (код " + exitCode.ToString(CultureInfo.InvariantCulture) + ")";
        var shown = (line ?? "").Trim();
        if (shown.Length == 0) return reason;
        return reason + ": " + (shown.Length > MaxLine ? shown.Substring(0, MaxLine) + "…" : shown);
    }
}
