using System.Drawing;
using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class ScreenFitTests
{
    private static readonly Rectangle Primary = new Rectangle(0, 0, 1920, 1040);
    private static readonly Rectangle Left = new Rectangle(-1280, 0, 1280, 984);

    [Theory]
    [InlineData(100, 100, 1280, 800)]
    [InlineData(-1200, 50, 1000, 700)]
    [InlineData(1800, 10, 800, 600)]
    [InlineData(-600, 0, 1200, 600)]
    public void Окно_с_заголовком_на_экране_видно(int x, int y, int width, int height)
    {
        Assert.True(ScreenFit.Visible(new Rectangle(x, y, width, height), new[] { Primary, Left }));
    }

    [Theory]
    [InlineData(3000, 100, 1280, 800)]
    [InlineData(100, 2000, 1280, 800)]
    [InlineData(100, -790, 1280, 800)]
    [InlineData(1900, 100, 800, 600)]
    [InlineData(-3000, 0, 800, 600)]
    public void Окно_за_экранами_не_видно(int x, int y, int width, int height)
    {
        Assert.False(ScreenFit.Visible(new Rectangle(x, y, width, height), new[] { Primary, Left }));
    }

    [Fact]
    public void Без_экранов_не_видно()
    {
        Assert.False(ScreenFit.Visible(new Rectangle(0, 0, 800, 600), new Rectangle[0]));
    }

    [Fact]
    public void По_центру_рабочей_области()
    {
        Assert.Equal(new Rectangle(320, 120, 1280, 800), ScreenFit.Centered(Primary, ScreenFit.DefaultWidth, ScreenFit.DefaultHeight));
        Assert.Equal(new Rectangle(-1280 + 40, 92, 1200, 800), ScreenFit.Centered(Left, 1200, 800));
    }

    [Fact]
    public void Больше_рабочей_области_ужимается_до_неё()
    {
        Assert.Equal(new Rectangle(10, 20, 1024, 700), ScreenFit.Centered(new Rectangle(10, 20, 1024, 700), 1280, 800));
    }
}
