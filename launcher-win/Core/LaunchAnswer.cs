using System.Globalization;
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
        var fields = JsonFields.Strings(line, "url", "links");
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
}
