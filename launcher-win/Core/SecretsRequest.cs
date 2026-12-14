using System;

namespace Worklog.Core;

public enum SecretsCommand
{
    Get,
    Set,
    Delete,
}

// The arguments of worklog-secrets.exe: <get|set|delete> <entry name>; the secret itself comes only on stdin.
public sealed class SecretsRequest
{
    // the Credential Manager's limit for a generic credential's blob
    public const int MaxSecretBytes = 2560;

    private SecretsRequest(SecretsCommand command, string service)
    {
        Command = command;
        Service = service;
    }

    public SecretsCommand Command { get; }

    public string Service { get; }

    public static SecretsRequest? Parse(string[] args)
    {
        if (args.Length != 2) return null;
        var service = args[1];
        if (service.Length == 0 || service.IndexOf('\0') >= 0) return null;
        switch (args[0])
        {
            case "get": return new SecretsRequest(SecretsCommand.Get, service);
            case "set": return new SecretsRequest(SecretsCommand.Set, service);
            case "delete": return new SecretsRequest(SecretsCommand.Delete, service);
            default: return null;
        }
    }

    public static bool Fits(int byteCount)
    {
        return byteCount >= 0 && byteCount <= MaxSecretBytes;
    }
}
