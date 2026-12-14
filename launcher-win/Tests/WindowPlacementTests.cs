using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class WindowPlacementTests
{
    [Theory]
    [InlineData(100, 50, 1280, 800, false, "100,50,1280,800,0")]
    [InlineData(-1920, -8, 1920, 1080, true, "-1920,-8,1920,1080,1")]
    [InlineData(0, 0, 480, 360, false, "0,0,480,360,0")]
    public void Круг_формат_и_разбор(int x, int y, int width, int height, bool maximized, string text)
    {
        Assert.Equal(text, WindowPlacement.Format(x, y, width, height, maximized));
        var placement = WindowPlacement.Parse(text);
        Assert.NotNull(placement);
        Assert.Equal(x, placement.X);
        Assert.Equal(y, placement.Y);
        Assert.Equal(width, placement.Width);
        Assert.Equal(height, placement.Height);
        Assert.Equal(maximized, placement.Maximized);
    }

    [Fact]
    public void Пробелы_и_перевод_строки_по_краям_не_мешают()
    {
        var placement = WindowPlacement.Parse("\uFEFF 10,20,800,600,1\r\n");
        Assert.NotNull(placement);
        Assert.Equal(800, placement.Width);
        Assert.True(placement.Maximized);
    }

    [Theory]
    [InlineData("0,0,479,600,0")]
    [InlineData("0,0,800,359,0")]
    [InlineData("0,0,0,0,0")]
    [InlineData("0,0,-800,-600,0")]
    public void Слишком_маленькое_окно_это_null(string text)
    {
        Assert.Null(WindowPlacement.Parse(text));
    }

    [Theory]
    [InlineData("")]
    [InlineData("мусор")]
    [InlineData("0,0,800,600")]
    [InlineData("0,0,800,600,0,1")]
    [InlineData("0,0,800,600,2")]
    [InlineData("0,0,800,600,true")]
    [InlineData("0,0,800.5,600,0")]
    [InlineData("0,0,99999999999,600,0")]
    [InlineData("0, 0,800,600,0")]
    [InlineData("0,0,800,600,")]
    public void Мусор_это_null(string text)
    {
        Assert.Null(WindowPlacement.Parse(text));
    }
}
