using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Worklog.Core;

namespace Worklog.Secrets;

// The Windows Credential Manager for server/secrets.ts: get, set and delete one generic credential.
// Exit codes: 0 done, 1 no such entry, 2 wrong arguments or a secret too long, 3 the store failed. stderr never carries the value.
internal static class Program
{
    private const int Done = 0;
    private const int NotFound = 1;
    private const int Refused = 2;
    private const int Failed = 3;

    private const uint CredTypeGeneric = 1;
    private const uint CredPersistLocalMachine = 2;
    private const int ErrorNotFound = 1168;

    private static int Main(string[] args)
    {
        var request = SecretsRequest.Parse(args);
        if (request == null)
        {
            Say("Использование: worklog-secrets get|set|delete <имя записи>; секрет для set — на stdin");
            return Refused;
        }
        try
        {
            switch (request.Command)
            {
                case SecretsCommand.Get: return Get(request.Service);
                case SecretsCommand.Set: return Set(request.Service);
                default: return Delete(request.Service);
            }
        }
        catch (Exception error)
        {
            // our own exceptions carry only Win32 codes and stream errors, never the value
            Say("Диспетчер учётных данных Windows не справился (" + request.Service + "): " + error.Message);
            return Failed;
        }
    }

    private static int Get(string service)
    {
        if (!CredRead(service, CredTypeGeneric, 0, out var handle))
        {
            var code = Marshal.GetLastWin32Error();
            if (code == ErrorNotFound) return NotFound;
            throw new Win32Exception(code);
        }
        byte[] secret;
        try
        {
            var credential = Marshal.PtrToStructure<Credential>(handle);
            secret = new byte[credential.CredentialBlobSize];
            if (secret.Length > 0) Marshal.Copy(credential.CredentialBlob, secret, 0, secret.Length);
        }
        finally
        {
            CredFree(handle);
        }
        try
        {
            using var stdout = Console.OpenStandardOutput();
            stdout.Write(secret, 0, secret.Length);
            stdout.Flush();
        }
        finally
        {
            Array.Clear(secret, 0, secret.Length);
        }
        return Done;
    }

    private static int Set(string service)
    {
        var secret = ReadAll(Console.OpenStandardInput());
        var blob = IntPtr.Zero;
        try
        {
            if (!SecretsRequest.Fits(secret.Length))
            {
                Say("Секрет длиннее " + SecretsRequest.MaxSecretBytes + " байт (" + service + ")");
                return Refused;
            }
            if (secret.Length > 0)
            {
                blob = Marshal.AllocHGlobal(secret.Length);
                Marshal.Copy(secret, 0, blob, secret.Length);
            }
            var credential = new Credential
            {
                Flags = 0,
                Type = CredTypeGeneric,
                TargetName = service,
                Comment = null,
                LastWritten = default,
                CredentialBlobSize = (uint)secret.Length,
                CredentialBlob = blob,
                Persist = CredPersistLocalMachine,
                AttributeCount = 0,
                Attributes = IntPtr.Zero,
                TargetAlias = null,
                UserName = Environment.UserName,
            };
            if (!CredWrite(ref credential, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
            return Done;
        }
        finally
        {
            if (blob != IntPtr.Zero)
            {
                Marshal.Copy(new byte[secret.Length], 0, blob, secret.Length);
                Marshal.FreeHGlobal(blob);
            }
            Array.Clear(secret, 0, secret.Length);
        }
    }

    private static int Delete(string service)
    {
        if (CredDelete(service, CredTypeGeneric, 0)) return Done;
        var code = Marshal.GetLastWin32Error();
        if (code == ErrorNotFound) return NotFound;
        throw new Win32Exception(code);
    }

    // stdin as bytes to the end, line breaks untouched
    private static byte[] ReadAll(Stream input)
    {
        using (input)
        using (var buffer = new MemoryStream())
        {
            input.CopyTo(buffer);
            return buffer.ToArray();
        }
    }

    // UTF-8 bytes straight to stderr: the console code page would mangle Cyrillic
    private static void Say(string text)
    {
        var bytes = new UTF8Encoding(false).GetBytes(text + "\n");
        using var stderr = Console.OpenStandardError();
        stderr.Write(bytes, 0, bytes.Length);
        stderr.Flush();
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential
    {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string? Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string? TargetAlias;
        public string? UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredWrite(ref Credential credential, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr buffer);
}
