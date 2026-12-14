using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class ProgramPointerTests
{
    private const string Home = @"C:\Users\Тест Тестов\AppData\Local\Worklog";
    private const string Node = @"C:\Users\Тест Тестов\AppData\Local\Worklog\runtime\node-1.2.3\node.exe";

    [Fact]
    public void Формат_две_строки_с_CRLF()
    {
        Assert.Equal($"home={Home}\r\nnode={Node}\r\n", ProgramPointer.Format(Home, Node));
    }

    [Theory]
    [InlineData("\r\n")]
    [InlineData("\n")]
    public void Разбор_с_любым_концом_строки(string eol)
    {
        var pointer = ProgramPointer.Parse($"home={Home}{eol}node={Node}{eol}");
        Assert.NotNull(pointer);
        Assert.Equal(Home, pointer.Home);
        Assert.Equal(Node, pointer.Node);
    }

    [Fact]
    public void Круг_формат_и_разбор()
    {
        var pointer = ProgramPointer.Parse(ProgramPointer.Format(Home, Node));
        Assert.NotNull(pointer);
        Assert.Equal(Home, pointer.Home);
        Assert.Equal(Node, pointer.Node);
    }

    [Fact]
    public void BOM_в_начале_разбирается()
    {
        var pointer = ProgramPointer.Parse($"\uFEFFhome={Home}\r\nnode={Node}");
        Assert.NotNull(pointer);
        Assert.Equal(Home, pointer.Home);
        Assert.Equal(Node, pointer.Node);
    }

    [Fact]
    public void Порядок_строк_и_чужие_строки_не_мешают()
    {
        var pointer = ProgramPointer.Parse($"version=1\nnode={Node}\n\nhome={Home}\n");
        Assert.NotNull(pointer);
        Assert.Equal(Home, pointer.Home);
        Assert.Equal(Node, pointer.Node);
    }

    [Fact]
    public void Знак_равенства_в_значении_остаётся()
    {
        var pointer = ProgramPointer.Parse(@"home=C:\a=b" + "\nnode=C:\\n=1\\node.exe\n");
        Assert.NotNull(pointer);
        Assert.Equal(@"C:\a=b", pointer.Home);
        Assert.Equal(@"C:\n=1\node.exe", pointer.Node);
    }

    [Theory]
    [InlineData("")]
    [InlineData("home=C:\\Worklog\r\n")]
    [InlineData("node=C:\\node.exe\r\n")]
    [InlineData("home=\r\nnode=C:\\node.exe\r\n")]
    [InlineData("home=C:\\Worklog\r\nnode=\r\n")]
    [InlineData("home=   \r\nnode=C:\\node.exe\r\n")]
    [InlineData("home=C:\\Worklog\r\nnode=\t \r\n")]
    [InlineData("HOME=C:\\Worklog\r\nNODE=C:\\node.exe\r\n")]
    [InlineData("мусор")]
    public void Нет_строки_или_пустое_значение_это_null(string text)
    {
        Assert.Null(ProgramPointer.Parse(text));
    }

    [Theory]
    [InlineData("", "C:\\node.exe")]
    [InlineData("C:\\Worklog", "")]
    [InlineData("  ", "C:\\node.exe")]
    [InlineData("C:\\a\r\nnode=C:\\b", "C:\\node.exe")]
    [InlineData("C:\\Worklog", "C:\\node.exe\n")]
    public void Формат_не_пишет_пустое_и_переводы_строк(string home, string node)
    {
        Assert.Throws<System.ArgumentException>(() => ProgramPointer.Format(home, node));
    }
}
