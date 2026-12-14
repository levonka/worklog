using System.Collections.Generic;
using System.Text;
using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class CommandLineTests
{
    public static TheoryData<string[], string> Cases => new()
    {
        { new[] { "a b" }, "\"a b\"" },
        { new[] { "a\"b" }, "\"a\\\"b\"" },
        { new[] { @"C:\Тест Тестов\" }, "\"C:\\Тест Тестов\\\\\"" },
        { new[] { "" }, "\"\"" },
        { new[] { "\"\"" }, "\"\\\"\\\"\"" },
        { new[] { "100%" }, "100%" },
        { new[] { "%PATH%" }, "%PATH%" },
        { new[] { "&|<>^!" }, "&|<>^!" },
        { new[] { @"\\server\share\" }, @"\\server\share\" },
        { new[] { "\"" }, "\"\\\"\"" },
        { new[] { "\\\"" }, "\"\\\\\\\"\"" },
        { new[] { "a\nb" }, "\"a\nb\"" },
        { new[] { "a\tb" }, "\"a\tb\"" },
        { new[] { "кириллица" }, "кириллица" },
        { new[] { @"a\\b c\" }, "\"a\\\\b c\\\\\"" },
        { new[] { "a", "", "b c", @"d\" }, "a \"\" \"b c\" d\\" },
        { new string[0], "" },
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Строка_по_таблице_и_разбор_по_правилам_Windows_возвращает_те_же_аргументы(string[] args, string expected)
    {
        var line = CommandLine.Join(args);
        Assert.Equal(expected, line);
        Assert.Equal(args, Parse(line));
    }

    [Theory]
    [InlineData(@"\")]
    [InlineData(@"\\")]
    [InlineData("\\\\\"")]
    [InlineData("\" \"")]
    [InlineData(" ")]
    [InlineData("a b\\")]
    [InlineData("\"a b\"")]
    [InlineData("--title=\"Тест\" & echo %PATH% !x!")]
    public void Один_аргумент_доходит_байт_в_байт(string arg)
    {
        Assert.Equal(new[] { arg }, Parse(CommandLine.Quote(arg)));
        Assert.Equal(new[] { "x", arg, "y" }, Parse(CommandLine.Join(new[] { "x", arg, "y" })));
    }

    [Fact]
    public void Простой_аргумент_без_кавычек()
    {
        Assert.Equal(@"C:\Temp\file.txt", CommandLine.Quote(@"C:\Temp\file.txt"));
    }

    // CommandLineToArgvW for arguments after the program name:
    // 2n backslashes + " -> n backslashes, quoting toggles; 2n+1 backslashes + " -> n backslashes and a literal ";
    // backslashes not followed by " are literal; space and tab outside quotes end an argument.
    private static List<string> Parse(string line)
    {
        var args = new List<string>();
        var current = new StringBuilder();
        var inQuotes = false;
        var started = false;
        var i = 0;
        while (i < line.Length)
        {
            var c = line[i];
            if (c == '\\')
            {
                var n = 0;
                while (i < line.Length && line[i] == '\\')
                {
                    n++;
                    i++;
                }
                started = true;
                if (i < line.Length && line[i] == '"')
                {
                    current.Append('\\', n / 2);
                    if (n % 2 == 1) current.Append('"');
                    else inQuotes = !inQuotes;
                    i++;
                }
                else
                {
                    current.Append('\\', n);
                }
                continue;
            }
            if (c == '"')
            {
                inQuotes = !inQuotes;
                started = true;
            }
            else if ((c == ' ' || c == '\t') && !inQuotes)
            {
                if (started) args.Add(current.ToString());
                current.Clear();
                started = false;
            }
            else
            {
                current.Append(c);
                started = true;
            }
            i++;
        }
        if (started) args.Add(current.ToString());
        return args;
    }
}
