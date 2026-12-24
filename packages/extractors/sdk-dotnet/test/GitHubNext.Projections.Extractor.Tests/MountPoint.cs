using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace GitHubNext.Projections.Extractor.Tests;

/// <summary>
/// Makes an existing, empty directory a mount point (a junction) in place, with <c>FSCTL_SET_REPARSE_POINT</c>, as
/// another process could while a reader holds the directory open; <c>mklink /J</c> only makes a new one.
/// </summary>
internal static partial class MountPoint
{
    private const uint GenericWrite = 0x4000_0000;

    /// <summary><c>FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE</c>: whatever a reader holding it allows.</summary>
    private const uint ShareAll = 0x1 | 0x2 | 0x4;

    private const uint OpenExisting = 3;
    private const uint BackupSemantics = 0x0200_0000;
    private const uint OpenReparsePoint = 0x0020_0000;
    private const uint SetReparsePoint = 0x0009_00A4;

    /// <summary><c>IO_REPARSE_TAG_MOUNT_POINT</c>.</summary>
    private const uint MountPointTag = 0xA000_0003;

    /// <summary>The bytes of <c>REPARSE_DATA_BUFFER</c>'s mount point fields before its names: four offsets and lengths.</summary>
    private const int NameFieldsBytes = 8;

    /// <summary>Makes the empty directory <paramref name="directory" /> a mount point leading to <paramref name="target" />.</summary>
    internal static void Set(string directory, string target)
    {
        var full = Path.GetFullPath(target);
        var substitute = Encoding.Unicode.GetBytes(@"\??\" + full);
        var print = Encoding.Unicode.GetBytes(full);
        using var stream = new MemoryStream();
        using (var writer = new BinaryWriter(stream))
        {
            writer.Write(MountPointTag);
            writer.Write((ushort)(NameFieldsBytes + substitute.Length + sizeof(char) + print.Length + sizeof(char)));
            writer.Write((ushort)0);
            writer.Write((ushort)0);
            writer.Write((ushort)substitute.Length);
            writer.Write((ushort)(substitute.Length + sizeof(char)));
            writer.Write((ushort)print.Length);
            writer.Write(substitute);
            writer.Write((ushort)0);
            writer.Write(print);
            writer.Write((ushort)0);
        }

        var buffer = stream.ToArray();
        using var handle = CreateFile(directory, GenericWrite, ShareAll, 0, OpenExisting, BackupSemantics | OpenReparsePoint, 0);
        if (handle.IsInvalid)
        {
            throw new IOException($"Cannot open {directory}: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
        }

        if (!DeviceIoControl(handle, SetReparsePoint, buffer, (uint)buffer.Length, 0, 0, out _, 0))
        {
            throw new IOException($"Cannot make {directory} a mount point: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
        }
    }

    [LibraryImport("kernel32.dll", EntryPoint = "CreateFileW", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
    private static partial SafeFileHandle CreateFile(
        string path, uint access, uint share, nint security, uint disposition, uint flags, nint template);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool DeviceIoControl(
        SafeFileHandle handle, uint code, byte[] input, uint inputLength, nint output, uint outputLength, out uint returned, nint overlapped);
}
