using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class SecretsRequestTests
{
    [Theory]
    [InlineData("get", SecretsCommand.Get)]
    [InlineData("set", SecretsCommand.Set)]
    [InlineData("delete", SecretsCommand.Delete)]
    public void Команда_и_имя_записи(string command, SecretsCommand expected)
    {
        var request = SecretsRequest.Parse(new[] { command, "worklog-jira-token" });
        Assert.NotNull(request);
        Assert.Equal(expected, request.Command);
        Assert.Equal("worklog-jira-token", request.Service);
    }

    [Fact]
    public void Имя_записи_как_есть_с_пробелами_и_кириллицей()
    {
        var request = SecretsRequest.Parse(new[] { "get", " запись \"x\" " });
        Assert.NotNull(request);
        Assert.Equal(" запись \"x\" ", request.Service);
    }

    public static TheoryData<string[]> Wrong => new()
    {
        new string[0],
        new[] { "get" },
        new[] { "get", "" },
        new[] { "get", "a\0b" },
        new[] { "GET", "worklog-jira-token" },
        new[] { "list", "worklog-jira-token" },
        new[] { "set", "worklog-jira-token", "secret" },
    };

    [Theory]
    [MemberData(nameof(Wrong))]
    public void Иное_это_null(string[] args)
    {
        Assert.Null(SecretsRequest.Parse(args));
    }

    [Theory]
    [InlineData(0, true)]
    [InlineData(2560, true)]
    [InlineData(2561, false)]
    public void Предел_секрета_2560_байт(int bytes, bool fits)
    {
        Assert.Equal(fits, SecretsRequest.Fits(bytes));
    }
}
