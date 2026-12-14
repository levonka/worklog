using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class LaunchAnswerTests
{
    [Theory]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\"}", "http://localhost:4317", false)]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"chrome\"}", "http://localhost:4317", true)]
    [InlineData("{\"links\":\"chrome\",\"url\":\"http://127.0.0.1:5000\"}", "http://127.0.0.1:5000", true)]
    [InlineData("  { \"url\" : \"http://localhost\" , \"links\" : \"system\" }\r\n", "http://localhost", false)]
    [InlineData("{\"url\":\"http://localhost:4317/\",\"links\":\"system\"}", "http://localhost:4317/", false)]
    [InlineData("{\"url\":\"http:\\/\\/localhost:4317\",\"links\":\"system\"}", "http://localhost:4317", false)]
    [InlineData("{\"url\":\"http://localhost:4317/?q=\\\"a\\\\b\\\"\",\"links\":\"system\"}", "http://localhost:4317/?q=\"a\\b\"", false)]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"extra\":\"x\"}", "http://localhost:4317", false)]
    [InlineData("{\"url\":\"\\u0068ttp://localhost:4317\",\"links\":\"system\"}", "http://localhost:4317", false)]
    public void Ответ_запускальщика_разобран(string line, string url, bool inChrome)
    {
        var answer = LaunchAnswer.Parse(line);
        Assert.NotNull(answer);
        Assert.Equal(url, answer.Url);
        Assert.Equal(inChrome, answer.LinksInChrome);
    }

    [Theory]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"n\":-12.5e+3}")]
    [InlineData("{\"n\":0,\"t\":true,\"f\":false,\"z\":null,\"url\":\"http://localhost:4317\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"o\":{\"a\":[1,\"x\",{\"b\":false}],\"c\":{}},\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"a\":[ ],\"s\":[ \"}\" , \"]\" ]}")]
    public void Чужой_ключ_с_любым_значением_пропущен(string line)
    {
        var answer = LaunchAnswer.Parse(line);
        Assert.NotNull(answer);
        Assert.Equal("http://localhost:4317", answer.Url);
        Assert.False(answer.LinksInChrome);
    }

    [Theory]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":tru}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":nul}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":-}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":[1,]}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":[1}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":{\"a\"}}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":{\"a\":1,}}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":{1:2}}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":\"a}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":undefined}")]
    [InlineData("{\"url\":null,\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":null}")]
    [InlineData("{\"url\":{\"href\":\"http://localhost:4317\"},\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":[\"system\"]}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"url\":1}")]
    public void Битое_значение_или_не_строка_в_url_и_links_это_null(string line)
    {
        Assert.Null(LaunchAnswer.Parse(line));
    }

    [Fact]
    public void Глубокая_вложенность_это_null_а_не_падение()
    {
        var deep = new string('[', 100_000) + new string(']', 100_000);
        Assert.Null(LaunchAnswer.Parse("{\"url\":\"http://localhost:4317\",\"links\":\"system\",\"x\":" + deep + "}"));
    }

    [Theory]
    [InlineData("{\"url\":\"http://example.com\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"https://localhost:4317\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost.example.com:4317\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost@example.com\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://127.0.0.1.example.com\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:99999\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:0\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317 x\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"HTTP://LOCALHOST:4317\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\\n\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"javascript:alert(1)//http://localhost\",\"links\":\"system\"}")]
    public void Чужой_адрес_это_null(string line)
    {
        Assert.Null(LaunchAnswer.Parse(line));
    }

    [Theory]
    [InlineData("")]
    [InlineData("Запускаю…")]
    [InlineData("{}")]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("{\"url\":\"http://localhost:4317\"}")]
    [InlineData("{\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"firefox\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"System\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":true}")]
    [InlineData("{\"url\":4317,\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\"")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\"} x")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\",}")]
    [InlineData("{\"url\":\"http://localhost:4317\" \"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"sys\\tem\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\\\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\\q\",\"links\":\"system\"}")]
    [InlineData("{\"url\":\"http://localhost:4317\",\"links\":\"system\"}\n{\"url\":\"http://localhost:4317\",\"links\":\"system\"}")]
    public void Мусор_это_null(string line)
    {
        Assert.Null(LaunchAnswer.Parse(line));
    }
}
