using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class CliCommandTests
{
    private const string Home = @"C:\Users\Тест Тестов\AppData\Local\Worklog";

    [Fact]
    public void Файл_текущей_версии_в_папке_программы()
    {
        Assert.Equal(Home + @"\app\current", CliCommand.CurrentFile(Home));
        Assert.Equal(Home + @"\app\current", CliCommand.CurrentFile(Home + @"\"));
    }

    [Fact]
    public void Скрипт_cli_выбранной_версии()
    {
        Assert.Equal(Home + @"\app\2026.12.14\cli\worklog.ts", CliCommand.Script(Home, "2026.12.14"));
        Assert.Equal(@"C:\app\2026.12.14.2\cli\worklog.ts", CliCommand.Script(@"C:\", "2026.12.14.2"));
    }

    [Theory]
    [InlineData("2026.12.14\n", "2026.12.14")]
    [InlineData("2026.12.14", "2026.12.14")]
    [InlineData("  2026.12.14.3 \r\n", "2026.12.14.3")]
    [InlineData("\uFEFF2026.12.14\r\n", "2026.12.14")]
    [InlineData("2026.12.14\nмусор\n", "2026.12.14")]
    public void Версия_первая_строка_без_пробелов(string text, string version)
    {
        Assert.Equal(version, CliCommand.Version(text));
    }

    [Theory]
    [InlineData("")]
    [InlineData("\n")]
    [InlineData("   \r\n")]
    [InlineData("\n2026.12.14\n")]
    [InlineData("..\\..\\x")]
    [InlineData("2026.12.14\\..\\..")]
    [InlineData("2026.1.14")]
    [InlineData("2026.12.14.")]
    [InlineData("2026.12.14 x")]
    [InlineData("２０２６.12.14")]
    public void Не_версия_это_null(string text)
    {
        Assert.Null(CliCommand.Version(text));
    }

    [Fact]
    public void Аргументы_node_скрипт_первым_остальные_как_есть()
    {
        var script = CliCommand.Script(Home, "2026.12.14");
        var line = CliCommand.Arguments(script, new[] { "todo", "a \"b\" & %PATH% !", "", @"C:\Тест\" });
        Assert.Equal(
            "\"" + script + "\" todo \"a \\\"b\\\" & %PATH% !\" \"\" C:\\Тест\\",
            line);
    }
}
