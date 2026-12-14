using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class LaunchFailureTests
{
    [Fact]
    public void Текст_ошибки_запускальщика_как_есть()
    {
        Assert.Equal("Порт 4317 занят другой программой\r\nвторая строка", LaunchFailure.Reason(1, null, new[] { "", "Порт 4317 занят другой программой", "вторая строка", "  " }));
    }

    [Fact]
    public void Без_текста_ошибки_код_и_строка_ответа()
    {
        Assert.Equal("Запускальщик Worklog не дал адреса окна (код 0): {\"url\":\"http://example.com\"}", LaunchFailure.Reason(0, "{\"url\":\"http://example.com\"}", new string[0]));
        Assert.Equal("Запускальщик Worklog не дал адреса окна (код 1)", LaunchFailure.Reason(1, null, new[] { " ", "" }));
        Assert.Equal("Запускальщик Worklog не дал адреса окна (код -1073741819)", LaunchFailure.Reason(-1073741819, "  ", new string[0]));
    }

    [Fact]
    public void Длинная_строка_ответа_обрезается()
    {
        var reason = LaunchFailure.Reason(0, new string('x', 1000), new string[0]);
        Assert.True(reason.Length < 400);
        Assert.EndsWith("…", reason);
    }
}
