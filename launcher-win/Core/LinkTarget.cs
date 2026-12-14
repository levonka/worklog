using System;

namespace Worklog.Core;

// Where the window sends an address the page navigates to or opens in a new window.
public enum LinkTarget
{
    Ignore,
    SameOrigin,
    Browser,
    Chrome,
    System,
}

public static class LinkTargets
{
    // a navigation: the launcher's own origin, about:, blob: and data: stay in the window; http(s) elsewhere goes to
    // the default browser or Chrome; other schemes to the system; local files and scripts nowhere
    public static LinkTarget Decide(string appUrl, string? url, bool linksInChrome)
    {
        if (url == null || !Uri.TryCreate(url, UriKind.Absolute, out var target)) return LinkTarget.Ignore;
        var scheme = target.Scheme;
        if (scheme == "about" || scheme == "blob" || scheme == "data") return LinkTarget.SameOrigin;
        if (scheme == "file" || scheme == "javascript") return LinkTarget.Ignore;
        if (!IsHttp(target)) return LinkTarget.System;
        if (target.Host.Length == 0) return LinkTarget.Ignore;
        if (Uri.TryCreate(appUrl, UriKind.Absolute, out var app) && SameOrigin(app, target)) return LinkTarget.SameOrigin;
        return linksInChrome ? LinkTarget.Chrome : LinkTarget.Browser;
    }

    // target="_blank" and window.open: never a second window, even the own origin opens outside (as on the mac)
    public static LinkTarget DecideNewWindow(string appUrl, string? url, bool linksInChrome)
    {
        var target = Decide(appUrl, url, linksInChrome);
        if (target != LinkTarget.SameOrigin) return target;
        if (!SameOrigin(appUrl, url)) return LinkTarget.Ignore;
        return linksInChrome ? LinkTarget.Chrome : LinkTarget.Browser;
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

    private static bool IsHttp(Uri uri)
    {
        return uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps;
    }

    private static bool SameOrigin(Uri app, Uri target)
    {
        return app.Scheme == target.Scheme
            && string.Equals(app.Host, target.Host, StringComparison.OrdinalIgnoreCase)
            && app.Port == target.Port;
    }
}
