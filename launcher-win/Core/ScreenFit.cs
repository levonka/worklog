using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;

namespace Worklog.Core;

// Whether a restored window can be reached on the current screens, and the default place when it cannot.
public static class ScreenFit
{
    public const int DefaultWidth = 1280;
    public const int DefaultHeight = 800;
    private const int CaptionHeight = 32;
    private const int MinVisibleWidth = 100;
    private const int MinVisibleHeight = 16;

    // the window's caption strip has to be on some work area, wide enough to grab
    public static bool Visible(Rectangle bounds, IEnumerable<Rectangle> workAreas)
    {
        var caption = new Rectangle(bounds.X, bounds.Y, bounds.Width, CaptionHeight);
        return workAreas.Any(area =>
        {
            var shared = Rectangle.Intersect(area, caption);
            return shared.Width >= MinVisibleWidth && shared.Height >= MinVisibleHeight;
        });
    }

    public static Rectangle Centered(Rectangle workArea, int width, int height)
    {
        var w = Math.Min(width, workArea.Width);
        var h = Math.Min(height, workArea.Height);
        return new Rectangle(workArea.X + (workArea.Width - w) / 2, workArea.Y + (workArea.Height - h) / 2, w, h);
    }
}
