namespace Worklog.Core;

// The page's notification, posted by the window's Notification stand-in: {"type":"notify","title","body","tag"};
// shaped for a balloon tip, whose title and text Windows caps and whose text must not be empty.
public sealed class NotifyMessage
{
    public const int MaxTitle = 63;
    public const int MaxText = 255;
    private const string Fallback = "Worklog";

    private NotifyMessage(string title, string text)
    {
        Title = title;
        Text = text;
    }

    public string Title { get; }

    public string Text { get; }

    public static NotifyMessage? Parse(string json)
    {
        var fields = JsonFields.Strings(json, "type", "title", "body");
        if (fields == null || !fields.TryGetValue("type", out var type) || type != "notify") return null;
        if (!fields.TryGetValue("title", out var title)) return null;
        var body = fields.TryGetValue("body", out var value) ? value : "";
        if (!string.IsNullOrWhiteSpace(body)) return new NotifyMessage(Cap(title, MaxTitle), Cap(body, MaxText));
        return new NotifyMessage("", Cap(string.IsNullOrWhiteSpace(title) ? Fallback : title, MaxText));
    }

    private static string Cap(string text, int max)
    {
        if (text.Length <= max) return text;
        var length = max - 1;
        if (char.IsHighSurrogate(text[length - 1])) length--;
        return text.Substring(0, length) + "…";
    }
}
