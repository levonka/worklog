using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Worklog.Core;

// A small strict JSON reader for one-line objects: the launcher's answer and the page's messages.
public static class JsonFields
{
    private static readonly Regex JsonNumber = new Regex(
        @"\G-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?",
        RegexOptions.CultureInvariant);

    private const int MaxDepth = 32;

    // the string values of the named keys of one JSON object; a named key with a non-string value fails it,
    // other keys are checked for shape and skipped
    public static Dictionary<string, string>? Strings(string text, params string[] keys)
    {
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        var i = 0;
        SkipSpace(text, ref i);
        if (!Take(text, ref i, '{')) return null;
        SkipSpace(text, ref i);
        if (!Take(text, ref i, '}'))
        {
            while (true)
            {
                var key = ParseString(text, ref i);
                if (key == null) return null;
                SkipSpace(text, ref i);
                if (!Take(text, ref i, ':')) return null;
                SkipSpace(text, ref i);
                if (Array.IndexOf(keys, key) >= 0)
                {
                    var value = ParseString(text, ref i);
                    if (value == null) return null;
                    fields[key] = value;
                }
                else if (!SkipValue(text, ref i, 0)) return null;
                SkipSpace(text, ref i);
                if (Take(text, ref i, '}')) break;
                if (!Take(text, ref i, ',')) return null;
                SkipSpace(text, ref i);
            }
        }
        SkipSpace(text, ref i);
        return i == text.Length ? fields : null;
    }

    private static string? ParseString(string text, ref int i)
    {
        if (!Take(text, ref i, '"')) return null;
        var result = new StringBuilder();
        while (i < text.Length)
        {
            var c = text[i++];
            if (c == '"') return result.ToString();
            if (c < ' ') return null;
            if (c != '\\')
            {
                result.Append(c);
                continue;
            }
            if (i == text.Length) return null;
            var escaped = text[i++];
            switch (escaped)
            {
                case '"': result.Append('"'); break;
                case '\\': result.Append('\\'); break;
                case '/': result.Append('/'); break;
                case 'b': result.Append('\b'); break;
                case 'f': result.Append('\f'); break;
                case 'n': result.Append('\n'); break;
                case 'r': result.Append('\r'); break;
                case 't': result.Append('\t'); break;
                case 'u':
                    if (i + 4 > text.Length) return null;
                    if (!int.TryParse(text.Substring(i, 4), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var code)) return null;
                    result.Append((char)code);
                    i += 4;
                    break;
                default: return null;
            }
        }
        return null;
    }

    private static bool SkipValue(string text, ref int i, int depth)
    {
        if (i >= text.Length || depth > MaxDepth) return false;
        switch (text[i])
        {
            case '"': return ParseString(text, ref i) != null;
            case '{': return SkipContainer(text, ref i, depth, '}', true);
            case '[': return SkipContainer(text, ref i, depth, ']', false);
            case 't': return TakeWord(text, ref i, "true");
            case 'f': return TakeWord(text, ref i, "false");
            case 'n': return TakeWord(text, ref i, "null");
            default: return SkipNumber(text, ref i);
        }
    }

    private static bool SkipContainer(string text, ref int i, int depth, char close, bool keyed)
    {
        i++;
        SkipSpace(text, ref i);
        if (Take(text, ref i, close)) return true;
        while (true)
        {
            if (keyed)
            {
                if (ParseString(text, ref i) == null) return false;
                SkipSpace(text, ref i);
                if (!Take(text, ref i, ':')) return false;
                SkipSpace(text, ref i);
            }
            if (!SkipValue(text, ref i, depth + 1)) return false;
            SkipSpace(text, ref i);
            if (Take(text, ref i, close)) return true;
            if (!Take(text, ref i, ',')) return false;
            SkipSpace(text, ref i);
        }
    }

    private static bool SkipNumber(string text, ref int i)
    {
        var match = JsonNumber.Match(text, i);
        if (!match.Success) return false;
        i += match.Length;
        return true;
    }

    private static bool TakeWord(string text, ref int i, string word)
    {
        if (string.CompareOrdinal(text, i, word, 0, word.Length) != 0) return false;
        i += word.Length;
        return true;
    }

    private static void SkipSpace(string text, ref int i)
    {
        while (i < text.Length && (text[i] == ' ' || text[i] == '\t' || text[i] == '\r' || text[i] == '\n')) i++;
    }

    private static bool Take(string text, ref int i, char expected)
    {
        if (i >= text.Length || text[i] != expected) return false;
        i++;
        return true;
    }
}
