using System.Globalization;

namespace Worklog.Core;

// The colour of the page's top bar for the window's title above it: {"type":"titleBar","color":"#rrggbb","dark":"true"|"false"}
public sealed class TitleBarMessage
{
    private TitleBarMessage(int colorRef, bool dark)
    {
        ColorRef = colorRef;
        Dark = dark;
    }

    // a Windows COLORREF: 0x00BBGGRR
    public int ColorRef { get; }

    public bool Dark { get; }

    public static TitleBarMessage? Parse(string json)
    {
        var fields = JsonFields.Strings(json, "type", "color", "dark");
        if (fields == null || !fields.TryGetValue("type", out var type) || type != "titleBar") return null;
        if (!fields.TryGetValue("color", out var color) || color.Length != 7 || color[0] != '#') return null;
        if (!int.TryParse(color.Substring(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var rgb)) return null;
        if (!fields.TryGetValue("dark", out var dark) || (dark != "true" && dark != "false")) return null;
        return new TitleBarMessage(((rgb & 0xFF) << 16) | (rgb & 0xFF00) | ((rgb >> 16) & 0xFF), dark == "true");
    }
}
