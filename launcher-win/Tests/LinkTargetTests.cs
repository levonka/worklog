using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class LinkTargetTests
{
    private const string App = "http://localhost:4317";

    private static LinkTarget Target(string? url, bool inChrome = false, string app = App)
    {
        return LinkTargets.Decide(app, url, inChrome).Target;
    }

    [Theory]
    [InlineData("http://localhost:4317")]
    [InlineData("http://localhost:4317/")]
    [InlineData("http://localhost:4317/directions/1?tab=notes#top")]
    [InlineData("HTTP://LOCALHOST:4317/x")]
    public void Свой_адрес_остаётся_в_окне(string url)
    {
        Assert.Equal(LinkTarget.SameOrigin, Target(url));
        Assert.Equal(LinkTarget.SameOrigin, Target(url, true));
    }

    [Theory]
    [InlineData("http://localhost/", "http://localhost:80/x")]
    [InlineData("http://127.0.0.1:5000/", "http://127.0.0.1:5000")]
    public void Порт_по_умолчанию_и_явный_совпадают(string app, string url)
    {
        Assert.Equal(LinkTarget.SameOrigin, Target(url, false, app));
    }

    [Theory]
    [InlineData("about:blank")]
    [InlineData("data:text/html,<p>x</p>")]
    [InlineData("blob:http://localhost:4317/0b1c2d3e")]
    public void Служебные_адреса_остаются_в_окне(string url)
    {
        Assert.Equal(LinkTarget.SameOrigin, Target(url, true));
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
        Assert.Equal(LinkTarget.Browser, Target(url));
        Assert.Equal(LinkTarget.Chrome, Target(url, true));
    }

    [Theory]
    [InlineData("mailto:someone@example.com")]
    [InlineData("MAILTO:someone@example.com")]
    [InlineData("tel:+70000000000")]
    [InlineData("rocketchat://room?host=example.com")]
    [InlineData("RocketChat://room?host=example.com")]
    [InlineData("tg://resolve?domain=x")]
    [InlineData("msteams:/l/chat/0/0")]
    [InlineData("MsTeams:/l/chat/0/0")]
    [InlineData("slack://open")]
    [InlineData("zoommtg://example.com/join?confno=1")]
    public void Известные_схемы_открываются_системой(string url)
    {
        Assert.Equal(LinkTarget.System, Target(url));
        Assert.Equal(LinkTarget.System, Target(url, true));
    }

    [Theory]
    [InlineData("file:///C:/Windows/System32/calc.exe")]
    [InlineData("FILE:///C:/x.exe")]
    [InlineData("javascript:alert(1)")]
    [InlineData("JavaScript:alert(1)")]
    [InlineData("vbscript:msgbox(1)")]
    [InlineData("shell:startup")]
    [InlineData("search:query=x")]
    [InlineData("search-ms:query=x&crumb=location:\\\\host\\share")]
    [InlineData("hcp://services/search?query=x")]
    [InlineData("its:C:/x.chm::/a.htm")]
    [InlineData("mk:@MSITStore:C:/x.chm::/a.htm")]
    [InlineData("res://shell32.dll/1")]
    [InlineData("mhtml:http://example.com/a.mht")]
    [InlineData("jar:http://example.com/a.jar!/b")]
    [InlineData("ms-msdt:/id PCWDiagnostic /skip force")]
    [InlineData("MS-MSDT:/id PCWDiagnostic")]
    [InlineData("ms-settings:privacy")]
    [InlineData("ms-officecmd:x")]
    [InlineData("vnd.ms-excel.sheet:x")]
    [InlineData("VND.MS-word:x")]
    public void Опасные_схемы_всегда_пропускаются(string url)
    {
        Assert.Equal(LinkTarget.Ignore, Target(url));
        Assert.Equal(LinkTarget.Ignore, Target(url, true));
        Assert.Equal(LinkTarget.Ignore, LinkTargets.DecideNewWindow(App, url, true).Target);
    }

    [Theory]
    [InlineData("vscode://file/C:/project/a.ts:10", "vscode")]
    [InlineData("jetbrains://idea/navigate", "jetbrains")]
    [InlineData("Spotify:track:1", "spotify")]
    [InlineData("msteamsx:/a", "msteamsx")]
    [InlineData("mss:/a", "mss")]
    public void Прочие_схемы_с_вопросом(string url, string scheme)
    {
        var decision = LinkTargets.Decide(App, url, true);
        Assert.Equal(LinkTarget.Ask, decision.Target);
        Assert.Equal(scheme, decision.Scheme);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("не адрес")]
    [InlineData("/relative/path")]
    [InlineData("http://")]
    [InlineData("mailto:a b@example.com")]
    [InlineData("vscode://file/a\nb")]
    public void Пустое_и_битое_пропускается(string? url)
    {
        Assert.Equal(LinkTarget.Ignore, Target(url, true));
    }

    [Theory]
    [InlineData("")]
    [InlineData("не адрес")]
    public void Без_своего_адреса_ничего_не_свое(string app)
    {
        Assert.Equal(LinkTarget.Browser, Target("http://localhost:4317/", false, app));
        Assert.Equal(LinkTarget.SameOrigin, Target("about:blank", false, app));
    }

    [Theory]
    [InlineData("HTTPS://Example.COM/a b?q=я", "https://example.com/a%20b?q=%D1%8F")]
    [InlineData("mailto:someone@example.com", "mailto:someone@example.com")]
    [InlineData("tel:+70000000000", "tel:+70000000000")]
    [InlineData("rocketchat://room?host=example.com", "rocketchat://room?host=example.com")]
    [InlineData("msteams:/l/chat/0/0", "msteams:/l/chat/0/0")]
    [InlineData("MAILTO:someone@example.com", "mailto:someone@example.com")]
    [InlineData("vscode://file/C:/a.ts:10", "vscode://file/C:/a.ts:10")]
    public void Наружу_уходит_канонический_адрес(string url, string expected)
    {
        Assert.Equal(expected, LinkTargets.Decide(App, url, false).Url);
    }

    [Fact]
    public void Пропущенный_адрес_пустой()
    {
        Assert.Equal("", LinkTargets.Decide(App, "javascript:alert(1)", false).Url);
        Assert.Equal("", LinkTargets.Decide(App, "не адрес", false).Url);
    }
}

public sealed class LinkTargetNewWindowTests
{
    private const string App = "http://localhost:4317";

    [Fact]
    public void Новое_окно_со_своим_адресом_открывается_снаружи()
    {
        Assert.Equal(LinkTarget.Browser, LinkTargets.DecideNewWindow(App, "http://localhost:4317/directions/1", false).Target);
        var chrome = LinkTargets.DecideNewWindow(App, "http://localhost:4317/directions/1", true);
        Assert.Equal(LinkTarget.Chrome, chrome.Target);
        Assert.Equal("http://localhost:4317/directions/1", chrome.Url);
    }

    [Theory]
    [InlineData("about:blank")]
    [InlineData("data:text/html,x")]
    [InlineData("blob:http://localhost:4317/0b1c")]
    [InlineData("file:///C:/x.exe")]
    [InlineData("")]
    public void Новое_окно_без_адреса_снаружи_пропускается(string url)
    {
        Assert.Equal(LinkTarget.Ignore, LinkTargets.DecideNewWindow(App, url, true).Target);
    }

    [Theory]
    [InlineData("https://example.com/", false, LinkTarget.Browser)]
    [InlineData("https://example.com/", true, LinkTarget.Chrome)]
    [InlineData("mailto:a@example.com", true, LinkTarget.System)]
    [InlineData("vscode://file/a", true, LinkTarget.Ask)]
    public void Новое_окно_с_чужим_адресом_как_переход(string url, bool inChrome, LinkTarget expected)
    {
        Assert.Equal(expected, LinkTargets.DecideNewWindow(App, url, inChrome).Target);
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
