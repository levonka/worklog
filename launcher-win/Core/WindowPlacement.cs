using System;
using System.Globalization;

namespace Worklog.Core;

// The window's bounds in one line: x,y,width,height,maximized (0 or 1).
public sealed class WindowPlacement
{
    public const int MinWidth = 480;
    public const int MinHeight = 360;

    private WindowPlacement(int x, int y, int width, int height, bool maximized)
    {
        X = x;
        Y = y;
        Width = width;
        Height = height;
        Maximized = maximized;
    }

    public int X { get; }

    public int Y { get; }

    public int Width { get; }

    public int Height { get; }

    public bool Maximized { get; }

    public static WindowPlacement? Parse(string text)
    {
        var parts = text.Trim('\uFEFF', ' ', '\t', '\r', '\n').Split(',');
        if (parts.Length != 5) return null;
        if (!Number(parts[0], out var x) || !Number(parts[1], out var y) || !Number(parts[2], out var width) || !Number(parts[3], out var height)) return null;
        if (width < MinWidth || height < MinHeight) return null;
        if (parts[4] == "1") return new WindowPlacement(x, y, width, height, true);
        if (parts[4] == "0") return new WindowPlacement(x, y, width, height, false);
        return null;
    }

    public static string Format(int x, int y, int width, int height, bool maximized)
    {
        return string.Join(",", new[]
        {
            x.ToString(CultureInfo.InvariantCulture),
            y.ToString(CultureInfo.InvariantCulture),
            width.ToString(CultureInfo.InvariantCulture),
            height.ToString(CultureInfo.InvariantCulture),
            maximized ? "1" : "0",
        });
    }

    private static bool Number(string text, out int value)
    {
        return int.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out value);
    }
}
