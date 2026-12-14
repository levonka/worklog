using System;

namespace Worklog.Core;

// worklog-program.txt beside a copy of worklog.exe: home=<program folder> and node=<node.exe>, UTF-8 without BOM, CRLF.
public sealed class ProgramPointer
{
    private ProgramPointer(string home, string node)
    {
        Home = home;
        Node = node;
    }

    public string Home { get; }

    public string Node { get; }

    public static ProgramPointer? Parse(string text)
    {
        string? home = null;
        string? node = null;
        foreach (var raw in text.TrimStart('\uFEFF').Split('\n'))
        {
            var line = raw.TrimEnd('\r');
            if (line.StartsWith("home=", StringComparison.Ordinal)) home = line.Substring("home=".Length);
            else if (line.StartsWith("node=", StringComparison.Ordinal)) node = line.Substring("node=".Length);
        }
        if (string.IsNullOrWhiteSpace(home) || string.IsNullOrWhiteSpace(node)) return null;
        return new ProgramPointer(home!, node!);
    }

    public static string Format(string home, string node)
    {
        Check(home, nameof(home));
        Check(node, nameof(node));
        return "home=" + home + "\r\nnode=" + node + "\r\n";
    }

    private static void Check(string value, string name)
    {
        if (string.IsNullOrWhiteSpace(value) || value.IndexOf('\r') >= 0 || value.IndexOf('\n') >= 0)
            throw new ArgumentException("an empty or blank value or a line break", name);
    }
}
