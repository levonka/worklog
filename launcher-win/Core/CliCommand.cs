using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace Worklog.Core;

// What worklog.exe runs: <node> "<home>\app\<version of app\current>\cli\worklog.ts" <its own arguments>.
public static class CliCommand
{
    // ECMAScript: \d is 0-9 only, as in shared/model.ts
    private static readonly Regex VersionPattern = new Regex(@"^\d{4}\.\d{2}\.\d{2}(\.\d+)?$", RegexOptions.ECMAScript);

    public static string CurrentFile(string home)
    {
        return Root(home) + @"\app\current";
    }

    public static string Script(string home, string version)
    {
        return Root(home) + @"\app\" + version + @"\cli\worklog.ts";
    }

    // the first line of app\current, trimmed; null unless it is a version
    public static string? Version(string currentText)
    {
        var line = currentText.TrimStart('﻿').Split('\n')[0].Trim();
        return VersionPattern.IsMatch(line) ? line : null;
    }

    public static string Arguments(string script, IEnumerable<string> args)
    {
        return CommandLine.Join(new[] { script }.Concat(args));
    }

    private static string Root(string home)
    {
        return home.TrimEnd('\\', '/');
    }
}
