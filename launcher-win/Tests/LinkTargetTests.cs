using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class LinkTargetTests
{
    private const string App = "http://localhost:4317";

    [Theory]
    [InlineData("http://localhost:4317")]
    [InlineData("http://localhost:4317/")]
    [InlineData("http://localhost:4317/directions/1?tab=notes#top")]
    [InlineData("HTTP://LOCALHOST:4317/x")]
    public void Свой_адрес_остаётся_в_окне(string url)
    {
        Assert.Equal(LinkTarget.SameOrigin, LinkTargets.Decide(App, url, false));
        Assert.Equal(LinkTarget.SameOrigin, LinkTargets.Decide(App, url, true));
    }

    [Theory]
    [InlineData("http://localhost/", "http://localhost:80/x")]
    [InlineData("http://127.0.0.1:5000/", "http://127.0.0.1:5000")]
    public void Порт_по_умолчанию_и_явный_совпадают(string app, string url)
    {
        Assert.Equal(LinkTarget.SameOrigin, LinkTargets.Decide(app, url, false));
    }

    [Theory]
    [InlineData("about:blank")]
    [InlineData("data:text/html,<p>x</p>")]
    [InlineData("blob:http://localhost:4317/0b1c2d3e")]
    public void Служебные_адреса_остаются_в_окне(string url)
    {
        Assert.Equal(LinkTarget.SameOrigin, LinkTargets.Decide(App, url, true));
    }

    [Theory]
    [InlineData("http://localhost:4318/")]
    [InlineData("http://127.0.0.1:4317/")]
    [InlineData("https://localhost:4317/")]
    [InlineData("https://example.com/a?b=c")]
    [InlineData("http://example.com")]
    [InlineData("https://пример.рф/путь")]
    public void Чужой_http_в_браузер_или_chrome(string url)
    {
        Assert.Equal(LinkTarget.Browser, LinkTargets.Decide(App, url, false));
        Assert.Equal(LinkTarget.Chrome, LinkTargets.Decide(App, url, true));
    }

    [Theory]
    [InlineData("mailto:someone@example.com")]
    [InlineData("rocketchat://room?host=example.com")]
    [InlineData("tg://resolve?domain=x")]
    [InlineData("msteams:/l/chat/0/0")]
    public void Прочие_схемы_системе(string url)
    {
        Assert.Equal(LinkTarget.System, LinkTargets.Decide(App, url, false));
        Assert.Equal(LinkTarget.System, LinkTargets.Decide(App, url, true));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("не адрес")]
    [InlineData("/relative/path")]
    [InlineData("http://")]
    [InlineData("file:///C:/Windows/System32/calc.exe")]
    [InlineData("javascript:alert(1)")]
    public void Пустое_битое_и_опасное_пропускается(string? url)
    {
        Assert.Equal(LinkTarget.Ignore, LinkTargets.Decide(App, url, true));
    }

    [Theory]
    [InlineData("")]
    [InlineData("не адрес")]
    public void Без_своего_адреса_ничего_не_свое(string app)
    {
        Assert.Equal(LinkTarget.Browser, LinkTargets.Decide(app, "http://localhost:4317/", false));
        Assert.Equal(LinkTarget.SameOrigin, LinkTargets.Decide(app, "about:blank", false));
    }
}

public sealed class LinkTargetNewWindowTests
{
    private const string App = "http://localhost:4317";

    [Fact]
    public void Новое_окно_со_своим_адресом_открывается_снаружи()
    {
        Assert.Equal(LinkTarget.Browser, LinkTargets.DecideNewWindow(App, "http://localhost:4317/directions/1", false));
        Assert.Equal(LinkTarget.Chrome, LinkTargets.DecideNewWindow(App, "http://localhost:4317/directions/1", true));
    }

    [Theory]
    [InlineData("about:blank")]
    [InlineData("data:text/html,x")]
    [InlineData("blob:http://localhost:4317/0b1c")]
    [InlineData("file:///C:/x.exe")]
    [InlineData("")]
    public void Новое_окно_без_адреса_снаружи_пропускается(string url)
    {
        Assert.Equal(LinkTarget.Ignore, LinkTargets.DecideNewWindow(App, url, true));
    }

    [Theory]
    [InlineData("https://example.com/", false, LinkTarget.Browser)]
    [InlineData("https://example.com/", true, LinkTarget.Chrome)]
    [InlineData("mailto:a@example.com", true, LinkTarget.System)]
    public void Новое_окно_с_чужим_адресом_как_переход(string url, bool inChrome, LinkTarget expected)
    {
        Assert.Equal(expected, LinkTargets.DecideNewWindow(App, url, inChrome));
    }
}

public sealed class SameOriginTests
{
    private const string App = "http://localhost:4317";

    [Theory]
    [InlineData("http://localhost:4317", true)]
    [InlineData("http://localhost:4317/a/b", true)]
    [InlineData("http://LocalHost:4317/", true)]
    [InlineData("http://localhost:4318/", false)]
    [InlineData("http://127.0.0.1:4317/", false)]
    [InlineData("https://localhost:4317/", false)]
    [InlineData("about:blank", false)]
    [InlineData("data:text/html,x", false)]
    [InlineData("null", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Сообщения_принимаются_только_со_своего_адреса(string? source, bool expected)
    {
        Assert.Equal(expected, LinkTargets.SameOrigin(App, source));
    }
}
