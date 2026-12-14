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
