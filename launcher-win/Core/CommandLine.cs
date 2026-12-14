using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace Worklog.Core;

// Builds command lines that CommandLineToArgvW and the MSVCRT split back into the same arguments.
public static class CommandLine
{
    public static string Join(IEnumerable<string> args)
    {
        return string.Join(" ", args.Select(Quote));
    }

    public static string Quote(string arg)
    {
        if (arg.Length > 0 && !arg.Any(c => c == '"' || char.IsWhiteSpace(c))) return arg;
        var result = new StringBuilder(arg.Length + 2);
        result.Append('"');
        var i = 0;
        while (i < arg.Length)
        {
            var backslashes = 0;
            while (i < arg.Length && arg[i] == '\\')
            {
                backslashes++;
                i++;
            }
            if (i == arg.Length)
            {
                result.Append('\\', backslashes * 2);
            }
            else if (arg[i] == '"')
            {
                result.Append('\\', backslashes * 2 + 1).Append('"');
                i++;
            }
            else
            {
                result.Append('\\', backslashes).Append(arg[i]);
                i++;
            }
        }
        result.Append('"');
        return result.ToString();
    }
}
