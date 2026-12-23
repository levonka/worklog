using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class TitleBarMessageTests
{
    [Theory]
    [InlineData("#ececf0", "false", 0x00F0ECEC, false)]
    [InlineData("#2a2a2e", "true", 0x002E2A2A, true)]
    [InlineData("#ECECF0", "false", 0x00F0ECEC, false)]
    public void Цвет_и_тема_из_сообщения_страницы(string color, string dark, int colorRef, bool isDark)
    {
        var message = TitleBarMessage.Parse("{\"type\":\"titleBar\",\"color\":\"" + color + "\",\"dark\":\"" + dark + "\"}");
        Assert.NotNull(message);
        Assert.Equal(colorRef, message.ColorRef);
        Assert.Equal(isDark, message.Dark);
    }

    [Theory]
    [InlineData("")]
    [InlineData("{\"type\":\"notify\",\"color\":\"#ececf0\",\"dark\":\"false\"}")]
    [InlineData("{\"type\":\"titleBar\",\"color\":\"ececf0\",\"dark\":\"false\"}")]
    [InlineData("{\"type\":\"titleBar\",\"color\":\"#eee\",\"dark\":\"false\"}")]
    [InlineData("{\"type\":\"titleBar\",\"color\":\"#ececfg\",\"dark\":\"false\"}")]
    [InlineData("{\"type\":\"titleBar\",\"color\":\"#ececf0\"}")]
    [InlineData("{\"type\":\"titleBar\",\"color\":\"#ececf0\",\"dark\":\"maybe\"}")]
    [InlineData("{\"type\":\"titleBar\",\"dark\":\"false\"}")]
    [InlineData("{\"type\":\"titleBar\",\"color\":\"#ececf0\",\"dark\":\"false\"")]
    public void Чужое_и_битое_сообщение_это_null(string json)
    {
        Assert.Null(TitleBarMessage.Parse(json));
    }
}
