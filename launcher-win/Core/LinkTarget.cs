using System;
using System.Linq;

namespace Worklog.Core;

// Where the window sends an address the page navigates to or opens in a new window.
public enum LinkTarget
{
    Ignore,
    SameOrigin,
    Browser,
    Chrome,
    System,
    Ask,
}

// The decision with the address to open (canonical for http(s), empty when ignored) and its scheme, lower case.
public sealed class LinkDecision
{
    public static readonly LinkDecision Ignored = new LinkDecision(LinkTarget.Ignore, "", "");

    public LinkDecision(LinkTarget target, string url, string scheme)
    {
        Target = target;
        Url = url;
        Scheme = scheme;
    }

    public LinkTarget Target { get; }

    public string Url { get; }

    public string Scheme { get; }
}

public static class LinkTargets
{
    // programs a work link may name: opened without a question
    private static readonly string[] SystemSchemes = { "mailto", "tel", "rocketchat", "tg", "msteams", "slack", "zoommtg" };

    // local files, scripts and Windows handlers known to run code: never opened
    private static readonly string[] DeniedSchemes = { "file", "javascript", "vbscript", "shell", "search", "search-ms", "hcp", "its", "mk", "res", "mhtml", "jar" };
    private static readonly string[] DeniedPrefixes = { "ms-", "vnd.ms-" };

    // a navigation: the launcher's own origin, about:, blob: and data: stay in the window; http(s) elsewhere goes to
    // the default browser or Chrome; known schemes to the system, denied ones nowhere, the rest after a question
    public static LinkDecision Decide(string appUrl, string? url, bool linksInChrome)
    {
        if (url == null || !Uri.TryCreate(url, UriKind.Absolute, out var target)) return LinkDecision.Ignored;
        var scheme = target.Scheme.ToLowerInvariant();
        if (scheme == "about" || scheme == "blob" || scheme == "data") return new LinkDecision(LinkTarget.SameOrigin, target.AbsoluteUri, scheme);
        if (Denied(scheme)) return LinkDecision.Ignored;
        if (!IsHttp(target))
        {
            var external = SchemeAddress(url, scheme);
            if (external == null) return LinkDecision.Ignored;
            return new LinkDecision(SystemSchemes.Contains(scheme) ? LinkTarget.System : LinkTarget.Ask, external, scheme);
        }
        if (target.Host.Length == 0) return LinkDecision.Ignored;
        if (Uri.TryCreate(appUrl, UriKind.Absolute, out var app) && SameOrigin(app, target)) return new LinkDecision(LinkTarget.SameOrigin, target.AbsoluteUri, scheme);
        return new LinkDecision(linksInChrome ? LinkTarget.Chrome : LinkTarget.Browser, target.AbsoluteUri, scheme);
    }

    // target="_blank" and window.open: never a second window, even the own origin opens outside (as on the mac)
    public static LinkDecision DecideNewWindow(string appUrl, string? url, bool linksInChrome)
    {
        var decision = Decide(appUrl, url, linksInChrome);
        if (decision.Target != LinkTarget.SameOrigin) return decision;
        if (!SameOrigin(appUrl, url)) return LinkDecision.Ignored;
        return new LinkDecision(linksInChrome ? LinkTarget.Chrome : LinkTarget.Browser, decision.Url, decision.Scheme);
    }

    // http(s) with the scheme, host and port of the launcher's url
    public static bool SameOrigin(string appUrl, string? url)
    {
        return url != null
            && Uri.TryCreate(appUrl, UriKind.Absolute, out var app)
            && Uri.TryCreate(url, UriKind.Absolute, out var target)
            && IsHttp(target)
            && target.Host.Length > 0
            && SameOrigin(app, target);
    }

    // a deep link as the page gave it with the checked scheme in front: AbsoluteUri would turn
    // rocketchat://room?host=… into rocketchat://room/?host=…
    private static string? SchemeAddress(string url, string scheme)
    {
        var text = url.Trim();
        var colon = text.IndexOf(':');
        if (colon < 0 || !string.Equals(text.Substring(0, colon), scheme, StringComparison.OrdinalIgnoreCase)) return null;
        if (text.Any(c => char.IsControl(c) || c == ' ')) return null;
        return scheme + text.Substring(colon);
    }

    private static bool Denied(string scheme)
    {
        return DeniedSchemes.Contains(scheme) || DeniedPrefixes.Any(prefix => scheme.StartsWith(prefix, StringComparison.Ordinal));
    }

    private static bool IsHttp(Uri uri)
    {
        return string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase)
            || string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
    }

    private static bool SameOrigin(Uri app, Uri target)
    {
        return string.Equals(app.Scheme, target.Scheme, StringComparison.OrdinalIgnoreCase)
            && string.Equals(app.Host, target.Host, StringComparison.OrdinalIgnoreCase)
            && app.Port == target.Port;
    }
}
