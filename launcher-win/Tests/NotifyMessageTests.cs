using Worklog.Core;
using Xunit;

namespace Worklog.Core.Tests;

public sealed class NotifyMessageTests
{
    [Fact]
    public void Заголовок_и_текст_из_сообщения_страницы()
    {
        var message = NotifyMessage.Parse("{\"type\":\"notify\",\"title\":\"Помидор закончен\",\"body\":\"Перерыв 5 минут\",\"tag\":\"worklog-focus\"}");
        Assert.NotNull(message);
        Assert.Equal("Помидор закончен", message.Title);
        Assert.Equal("Перерыв 5 минут", message.Text);
    }

    [Theory]
    [InlineData("{\"type\":\"notify\",\"title\":\"Только заголовок\",\"body\":\"\",\"tag\":\"\"}")]
    [InlineData("{\"type\":\"notify\",\"title\":\"Только заголовок\",\"body\":\"  \"}")]
    [InlineData("{\"type\":\"notify\",\"title\":\"Только заголовок\"}")]
    public void Без_текста_заголовок_становится_текстом(string json)
    {
        var message = NotifyMessage.Parse(json);
        Assert.NotNull(message);
        Assert.Equal("", message.Title);
        Assert.Equal("Только заголовок", message.Text);
    }

    [Fact]
    public void Пустое_уведомление_получает_имя_программы()
    {
        var message = NotifyMessage.Parse("{\"type\":\"notify\",\"title\":\"\",\"body\":\"\"}");
        Assert.NotNull(message);
        Assert.Equal("", message.Title);
        Assert.Equal("Worklog", message.Text);
    }

    [Fact]
    public void Длинные_строки_обрезаются_с_многоточием()
    {
        var message = NotifyMessage.Parse("{\"type\":\"notify\",\"title\":\"" + new string('з', 200) + "\",\"body\":\"" + new string('т', 1000) + "\"}");
        Assert.NotNull(message);
        Assert.Equal(NotifyMessage.MaxTitle, message.Title.Length);
        Assert.Equal(NotifyMessage.MaxText, message.Text.Length);
        Assert.EndsWith("…", message.Title);
        Assert.EndsWith("…", message.Text);
        Assert.Equal(new string('з', NotifyMessage.MaxTitle - 1), message.Title.Substring(0, NotifyMessage.MaxTitle - 1));
    }

    [Fact]
    public void Обрезка_не_разрывает_суррогатную_пару()
    {
        var title = new string('з', NotifyMessage.MaxTitle - 2) + "😀😀";
        var message = NotifyMessage.Parse("{\"type\":\"notify\",\"title\":\"" + title + "\",\"body\":\"x\"}");
        Assert.NotNull(message);
        Assert.False(char.IsHighSurrogate(message.Title[message.Title.Length - 2]));
        Assert.EndsWith("…", message.Title);
        Assert.True(message.Title.Length <= NotifyMessage.MaxTitle);
    }

    [Fact]
    public void Строка_ровно_в_предел_не_обрезается()
    {
        var body = new string('т', NotifyMessage.MaxText);
        var message = NotifyMessage.Parse("{\"type\":\"notify\",\"title\":\"t\",\"body\":\"" + body + "\"}");
        Assert.NotNull(message);
        Assert.Equal(body, message.Text);
    }

    [Theory]
    [InlineData("")]
    [InlineData("\"notify\"")]
    [InlineData("{}")]
    [InlineData("{\"type\":\"other\",\"title\":\"x\"}")]
    [InlineData("{\"title\":\"x\",\"body\":\"y\"}")]
    [InlineData("{\"type\":\"notify\",\"body\":\"y\"}")]
    [InlineData("{\"type\":\"notify\",\"title\":1,\"body\":\"y\"}")]
    [InlineData("{\"type\":\"notify\",\"title\":\"x\",\"body\":null}")]
    [InlineData("{\"type\":\"notify\",\"title\":\"x\"")]
    public void Чужое_и_битое_сообщение_это_null(string json)
    {
        Assert.Null(NotifyMessage.Parse(json));
    }

    [Fact]
    public void Лишние_поля_не_мешают()
    {
        var message = NotifyMessage.Parse("{\"type\":\"notify\",\"title\":\"a\",\"body\":\"b\",\"tag\":\"t\",\"extra\":{\"n\":[1,2]}}");
        Assert.NotNull(message);
        Assert.Equal("b", message.Text);
    }
}
