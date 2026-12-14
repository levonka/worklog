using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Worklog.Core;

// The one JSON line of program-launch-main.ts: {"url":"http://localhost:<port>","links":"system"|"chrome"}.
public sealed class LaunchAnswer
{
    private static readonly Regex LocalUrl = new Regex(
        @"^http://(?:127\.0\.0\.1|localhost)(?::(?<port>[0-9]{1,5}))?(?:/[^\s]*)?\z",
        RegexOptions.CultureInvariant);

    private LaunchAnswer(string url, bool linksInChrome)
    {
        Url = url;
        LinksInChrome = linksInChrome;
    }

    public string Url { get; }

    public bool LinksInChrome { get; }

    public static LaunchAnswer? Parse(string line)
    {
        var fields = ParseObject(line);
        if (fields == null) return null;
        if (!fields.TryGetValue("url", out var url) || !fields.TryGetValue("links", out var links)) return null;
        if (!IsLocalUrl(url)) return null;
        if (links == "chrome") return new LaunchAnswer(url, true);
        if (links == "system") return new LaunchAnswer(url, false);
        return null;
    }

    private static bool IsLocalUrl(string url)
    {
        var match = LocalUrl.Match(url);
        if (!match.Success) return false;
        var port = match.Groups["port"];
        if (!port.Success) return true;
        var number = int.Parse(port.Value, NumberStyles.None, CultureInfo.InvariantCulture);
        return number >= 1 && number <= 65535;
    }

    // a flat JSON object whose values are all strings
    private static Dictionary<string, string>? ParseObject(string text)
    {
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        var i = 0;
        SkipSpace(text, ref i);
        if (!Take(text, ref i, '{')) return null;
        SkipSpace(text, ref i);
        if (!Take(text, ref i, '}'))
        {
            while (true)
            {
                var key = ParseString(text, ref i);
                if (key == null) return null;
                SkipSpace(text, ref i);
                if (!Take(text, ref i, ':')) return null;
                SkipSpace(text, ref i);
                var value = ParseString(text, ref i);
                if (value == null) return null;
                fields[key] = value;
                SkipSpace(text, ref i);
                if (Take(text, ref i, '}')) break;
                if (!Take(text, ref i, ',')) return null;
                SkipSpace(text, ref i);
            }
        }
        SkipSpace(text, ref i);
        return i == text.Length ? fields : null;
    }

    private static string? ParseString(string text, ref int i)
    {
        if (!Take(text, ref i, '"')) return null;
        var result = new StringBuilder();
        while (i < text.Length)
        {
            var c = text[i++];
            if (c == '"') return result.ToString();
            if (c < ' ') return null;
            if (c != '\\')
            {
                result.Append(c);
                continue;
            }
            if (i == text.Length) return null;
            var escaped = text[i++];
            switch (escaped)
            {
                case '"': result.Append('"'); break;
                case '\\': result.Append('\\'); break;
                case '/': result.Append('/'); break;
                case 'b': result.Append('\b'); break;
                case 'f': result.Append('\f'); break;
                case 'n': result.Append('\n'); break;
                case 'r': result.Append('\r'); break;
                case 't': result.Append('\t'); break;
                case 'u':
                    if (i + 4 > text.Length) return null;
                    if (!int.TryParse(text.Substring(i, 4), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var code)) return null;
                    result.Append((char)code);
                    i += 4;
                    break;
                default: return null;
            }
        }
        return null;
    }

    private static void SkipSpace(string text, ref int i)
    {
        while (i < text.Length && (text[i] == ' ' || text[i] == '\t' || text[i] == '\r' || text[i] == '\n')) i++;
    }

    private static bool Take(string text, ref int i, char expected)
    {
        if (i >= text.Length || text[i] != expected) return false;
        i++;
        return true;
    }
}
