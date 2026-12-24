using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// Opens a file for reading without following a symlink: at its last component (<see cref="OpenRead" />), as the Rust
/// SDK's <c>read_file</c> does, with <c>O_NOFOLLOW</c> on Unix and <c>FILE_FLAG_OPEN_REPARSE_POINT</c> on Windows (which
/// opens the link itself, so the regular-file check refuses it); or at any component below a root
/// (<see cref="OpenBeneath" />), each component opened relative to the directory before it. A file or a directory
/// swapped for a symlink or a junction after it was inspected can't be read through.
/// </summary>
internal static partial class NoFollow
{
    private const uint GenericRead = 0x8000_0000;
    private const uint FileShareRead = 0x1;
    private const uint FileShareWrite = 0x2;
    private const uint OpenExisting = 3;
    private const uint FileFlagOpenReparsePoint = 0x0020_0000;
    private const uint FileFlagBackupSemantics = 0x0200_0000;

    /// <summary><c>SYNCHRONIZE</c>, which a handle opened for synchronous I/O needs.</summary>
    private const uint Synchronize = 0x0010_0000;

    /// <summary><c>FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE</c>: what a directory held open needs.</summary>
    private const uint DirectoryAccess = 0x1 | 0x20 | 0x80 | Synchronize;

    /// <summary><c>FILE_OPEN</c>: open what exists, never create.</summary>
    private const uint FileOpen = 1;

    /// <summary><c>FILE_DIRECTORY_FILE</c>: the name must be a directory.</summary>
    private const uint FileDirectoryFile = 0x1;

    /// <summary><c>FILE_SYNCHRONOUS_IO_NONALERT</c>: reads complete before they return.</summary>
    private const uint FileSynchronousIoNonAlert = 0x20;

    /// <summary><c>FILE_NON_DIRECTORY_FILE</c>: the name must not be a directory.</summary>
    private const uint FileNonDirectoryFile = 0x40;

    /// <summary><c>FILE_OPEN_REPARSE_POINT</c>: open a reparse point (a symlink or a junction) itself, never what it points to.</summary>
    private const uint FileOpenReparsePoint = 0x0020_0000;

    /// <summary><c>OBJ_CASE_INSENSITIVE</c>, as Windows' own path opens are.</summary>
    private const uint ObjCaseInsensitive = 0x40;

    /// <summary><c>OBJ_DONT_REPARSE</c>: fail rather than follow a reparse point while opening.</summary>
    private const uint ObjDontReparse = 0x1000;

    /// <summary><c>FILE_TYPE_DISK</c>: a file on disk, not a pipe or a device.</summary>
    private const uint FileTypeDisk = 1;

    /// <summary><c>STATUS_NOT_A_DIRECTORY</c>: a component expected to be a directory isn't one.</summary>
    private const int StatusNotADirectory = unchecked((int)0xC000_0103);

    /// <summary><c>STATUS_FILE_IS_A_DIRECTORY</c>: the file at the end of the path is a directory.</summary>
    private const int StatusFileIsADirectory = unchecked((int)0xC000_00BA);

    /// <summary><c>STATUS_REPARSE_POINT_ENCOUNTERED</c>, what <c>OBJ_DONT_REPARSE</c> answers for a reparse point.</summary>
    private const int StatusReparsePointEncountered = unchecked((int)0xC000_050B);

    /// <summary><c>STATUS_OBJECT_NAME_INVALID</c>: a name longer than a <c>UNICODE_STRING</c> holds.</summary>
    private const int StatusObjectNameInvalid = unchecked((int)0xC000_0033);

    /// <summary>
    /// For tests: called on Windows with each directory's path once <see cref="OpenBeneath" /> has opened and checked it
    /// and while it holds it, so a test can change the directory in place before the walk goes on.
    /// </summary>
    [ThreadStatic]
    internal static Action<string>? AfterDirectoryChecked;

    /// <summary>
    /// A handle to read the regular file <paramref name="relative" /> (<c>/</c>-separated, without <c>.</c> or
    /// <c>..</c>) under the directory <paramref name="root" />, reached without following a symlink at any component
    /// below <paramref name="root" />. On Unix each directory is opened relative to the one before it
    /// (<c>openat</c> with <c>O_NOFOLLOW | O_DIRECTORY</c>). On Windows each component is opened relative to the handle of
    /// the directory before it (<c>NtCreateFile</c>), never by a path from the root, as itself rather than what a reparse
    /// point points to, and held open without delete sharing until the file is open; a symlink or a junction is refused.
    /// </summary>
    /// <exception cref="IOException">It can't be opened, a component is a symlink, or it isn't a regular file.</exception>
    internal static SafeFileHandle OpenBeneath(string root, string relative)
    {
        var parts = relative.Split('/');
        var path = Path.Join([root, .. parts]);
        if (OperatingSystem.IsWindows())
        {
            return OpenBeneathWindows(root, parts, path);
        }

        var (flags, directoryFlags) = (UnixFlags(), UnixDirectoryFlags());
        var (current, opened) = Open(root, directoryFlags & ~NoFollowFlag());
        if (current < 0)
        {
            throw new IOException($"Cannot open {path}", new IOException(Marshal.GetPInvokeErrorMessage(opened)));
        }

        foreach (var part in parts[..^1])
        {
            var (next, error) = OpenAt(current, part, directoryFlags);
            Close(current);
            if (next < 0)
            {
                throw new IOException($"Cannot open {path}: {part} is a symlink or not a directory", new IOException(Marshal.GetPInvokeErrorMessage(error)));
            }

            current = next;
        }

        var (descriptor, failed) = OpenAt(current, parts[^1], flags);
        Close(current);
        if (descriptor < 0)
        {
            throw new IOException($"Cannot open {path}", new IOException(Marshal.GetPInvokeErrorMessage(failed)));
        }

        return Checked(new SafeFileHandle(descriptor, ownsHandle: true), path);
    }

    /// <summary>
    /// <see cref="OpenBeneath" /> on Windows. The root is opened by its path, following a link it may itself be, as the
    /// request gives it; then each component by its name relative to the handle of the directory before it. A directory
    /// turned into a junction in place after its check can't redirect the next open, which resolves one name inside the
    /// directory the held handle has open.
    /// </summary>
    private static SafeFileHandle OpenBeneathWindows(string root, string[] parts, string path)
    {
        var held = new List<SafeFileHandle>();
        try
        {
            var directory = CreateFile(LongPath(Path.GetFullPath(root)), DirectoryAccess, FileShareRead | FileShareWrite, 0, OpenExisting, FileFlagBackupSemantics, 0);
            held.Add(directory);
            if (directory.IsInvalid)
            {
                throw new IOException($"Cannot open {path}", new IOException(Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())));
            }

            var cursor = root;
            foreach (var part in parts[..^1])
            {
                cursor = Path.Join(cursor, part);
                var status = OpenRelative(directory, part, DirectoryAccess, FileShareRead | FileShareWrite, FileDirectoryFile, out var next);
                if (status is StatusReparsePointEncountered or StatusNotADirectory)
                {
                    throw new IOException($"Cannot open {path}: {cursor} is a symlink or not a directory");
                }
                else if (next is null)
                {
                    throw CannotOpen(path, status);
                }

                held.Add(next);
                directory = next;
                if ((File.GetAttributes(directory) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
                {
                    throw new IOException($"Cannot open {path}: {cursor} is a symlink or not a directory");
                }

                AfterDirectoryChecked?.Invoke(cursor);
            }

            var opened = OpenRelative(directory, parts[^1], GenericRead | Synchronize, FileShareRead, FileNonDirectoryFile, out var file);
            if (opened is StatusReparsePointEncountered or StatusFileIsADirectory)
            {
                throw new IOException($"Not a regular file: {path}");
            }
            else if (file is null)
            {
                throw CannotOpen(path, opened);
            }

            if (GetFileType(file) != FileTypeDisk)
            {
                file.Dispose();
                throw new IOException($"Not a regular file: {path}");
            }

            return Checked(file, path);
        }
        finally
        {
            foreach (var directory in held)
            {
                directory.Dispose();
            }
        }
    }

    /// <summary>
    /// Opens <paramref name="name" />, one component, relative to the directory <paramref name="parent" /> has open, as
    /// itself: a reparse point is opened, never followed, or the open fails with
    /// <see cref="StatusReparsePointEncountered" />. Its <c>NTSTATUS</c>, and the handle when it is 0.
    /// </summary>
    private static unsafe int OpenRelative(SafeFileHandle parent, string name, uint access, uint share, uint kind, out SafeFileHandle? handle)
    {
        handle = null;
        var bytes = name.Length * sizeof(char);
        if (bytes > ushort.MaxValue)
        {
            return StatusObjectNameInvalid;
        }

        fixed (char* characters = name)
        {
            var unicode = new UnicodeString { Length = (ushort)bytes, MaximumLength = (ushort)bytes, Buffer = characters };
            var attributes = new ObjectAttributes
            {
                Length = (uint)sizeof(ObjectAttributes),
                RootDirectory = parent.DangerousGetHandle(),
                ObjectName = &unicode,
                Attributes = ObjCaseInsensitive | ObjDontReparse,
            };
            IoStatusBlock io;
            var status = NtCreateFile(out var opened, access, &attributes, &io, null, 0, share, FileOpen, kind | FileSynchronousIoNonAlert | FileOpenReparsePoint, 0, 0);
            if (status == 0)
            {
                handle = new SafeFileHandle(opened, ownsHandle: true);
            }

            return status;
        }
    }

    /// <summary>The open of <paramref name="path" /> failed with <paramref name="status" />, said as Windows says its error.</summary>
    private static IOException CannotOpen(string path, int status) =>
        new($"Cannot open {path}", new IOException(Marshal.GetPInvokeErrorMessage((int)RtlNtStatusToDosError(status))));

    /// <summary><paramref name="path" />, a full path, as Windows opens a path of any length: <c>\\?\C:\...</c>, or <c>\\?\UNC\server\...</c>.</summary>
    private static string LongPath(string path)
    {
        if (path.StartsWith(@"\\?\", StringComparison.Ordinal) || path.StartsWith(@"\\.\", StringComparison.Ordinal))
        {
            return path;
        }
        else if (path.StartsWith(@"\\", StringComparison.Ordinal))
        {
            return @"\\?\UNC\" + path[2..];
        }
        else
        {
            return @"\\?\" + path;
        }
    }

    /// <summary>A handle to read <paramref name="path" />, a regular file reached without following a final symlink.</summary>
    /// <exception cref="IOException">It can't be opened, or isn't a regular file.</exception>
    internal static SafeFileHandle OpenRead(string path)
    {
        SafeFileHandle handle;
        if (OperatingSystem.IsWindows())
        {
            handle = CreateFile(path, GenericRead, FileShareRead, 0, OpenExisting, FileFlagOpenReparsePoint, 0);
            if (handle.IsInvalid)
            {
                var error = Marshal.GetLastPInvokeError();
                handle.Dispose();
                throw new IOException($"Cannot open {path}", new IOException(Marshal.GetPInvokeErrorMessage(error)));
            }
        }
        else
        {
            var (descriptor, error) = Open(path, UnixFlags());
            if (descriptor < 0)
            {
                throw new IOException($"Cannot open {path}", new IOException(Marshal.GetPInvokeErrorMessage(error)));
            }

            handle = new SafeFileHandle(descriptor, ownsHandle: true);
        }

        return Checked(handle, path);
    }

    /// <summary>
    /// <paramref name="handle" />, once it is a regular file's; else it is closed and the open fails. On Unix the
    /// attributes don't tell a named pipe or a socket, which anyone can make, from a file, so it must also have a length
    /// to seek within, as neither has. A device, which only root can make and no checkout writes, is read within the
    /// caller's bound.
    /// </summary>
    private static SafeFileHandle Checked(SafeFileHandle handle, string path)
    {
        try
        {
            if ((File.GetAttributes(handle) & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) != 0)
            {
                throw new IOException($"Not a regular file: {path}");
            }

            if (!OperatingSystem.IsWindows())
            {
                try
                {
                    _ = RandomAccess.GetLength(handle);
                }
                catch (NotSupportedException error)
                {
                    throw new IOException($"Not a regular file: {path}", error);
                }
            }
        }
        catch
        {
            handle.Dispose();
            throw;
        }

        return handle;
    }

    /// <summary><c>O_NOFOLLOW</c> as this operating system and architecture number it.</summary>
    private static int NoFollowFlag()
    {
        if (OperatingSystem.IsMacOS() || OperatingSystem.IsIOS() || OperatingSystem.IsMacCatalyst() || OperatingSystem.IsFreeBSD())
        {
            return 0x0100;
        }

        return ArmOrPower() ? 0x8000 : 0x2_0000;
    }

    /// <summary><c>O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC</c> as this operating system and architecture number them.</summary>
    private static int UnixDirectoryFlags()
    {
        if (OperatingSystem.IsMacOS() || OperatingSystem.IsIOS() || OperatingSystem.IsMacCatalyst())
        {
            return 0x10_0000 | 0x0100 | 0x0100_0000;
        }

        if (OperatingSystem.IsFreeBSD())
        {
            return 0x2_0000 | 0x0100 | 0x0010_0000;
        }

        // Linux: O_DIRECTORY and O_NOFOLLOW are 0x4000 and 0x8000 on ARM and POWER, 0x10000 and 0x20000 elsewhere.
        return (ArmOrPower() ? 0x4000 : 0x1_0000) | NoFollowFlag() | 0x8_0000;
    }

    /// <summary>Whether this is Linux on ARM or POWER, which number some <c>open</c> flags their own way.</summary>
    private static bool ArmOrPower() =>
        RuntimeInformation.ProcessArchitecture is Architecture.Arm or Architecture.Arm64 or Architecture.Armv6 or Architecture.Ppc64le;

    /// <summary>
    /// <c>O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC</c> as this operating system and architecture number them:
    /// <c>O_NONBLOCK</c> so a FIFO swapped in doesn't block the open, and the regular-file check then refuses it.
    /// </summary>
    private static int UnixFlags()
    {
        if (OperatingSystem.IsMacOS() || OperatingSystem.IsIOS() || OperatingSystem.IsMacCatalyst())
        {
            return 0x0100 | 0x0004 | 0x0100_0000;
        }

        if (OperatingSystem.IsFreeBSD())
        {
            return 0x0100 | 0x0004 | 0x0010_0000;
        }

        return NoFollowFlag() | 0x0800 | 0x8_0000;
    }

    /// <summary><c>open(path, flags)</c> from the C library, and <c>errno</c> when it fails.</summary>
    private static unsafe (int Descriptor, int Error) Open(string path, int flags)
    {
        var open = (delegate* unmanaged<byte*, int, int>)NativeLibrary.GetExport(CLibrary.Value, "open");
        var bytes = Encoding.UTF8.GetBytes(path + '\0');
        fixed (byte* name = bytes)
        {
            var descriptor = open(name, flags);
            return (descriptor, descriptor < 0 ? Marshal.GetLastSystemError() : 0);
        }
    }

    /// <summary><c>openat(directory, name, flags)</c> from the C library, and <c>errno</c> when it fails.</summary>
    private static unsafe (int Descriptor, int Error) OpenAt(int directory, string name, int flags)
    {
        var openAt = (delegate* unmanaged<int, byte*, int, int>)NativeLibrary.GetExport(CLibrary.Value, "openat");
        var bytes = Encoding.UTF8.GetBytes(name + '\0');
        fixed (byte* named = bytes)
        {
            var descriptor = openAt(directory, named, flags);
            return (descriptor, descriptor < 0 ? Marshal.GetLastSystemError() : 0);
        }
    }

    /// <summary><c>close(descriptor)</c> from the C library.</summary>
    private static unsafe void Close(int descriptor)
    {
        var close = (delegate* unmanaged<int, int>)NativeLibrary.GetExport(CLibrary.Value, "close");
        _ = close(descriptor);
    }

    /// <summary>
    /// The C library, loaded by a name that resolves wherever .NET runs: glibc's <c>libc.so.6</c> (its <c>libc.so</c> is
    /// a linker script), musl's <c>libc.so</c>, or the runtime's own probing for <c>libc</c> (macOS's <c>libc.dylib</c>).
    /// </summary>
    private static readonly Lazy<nint> CLibrary = new(() =>
    {
        foreach (var name in (string[])["libc.so.6", "libc.so", "libc", "/usr/lib/libSystem.B.dylib"])
        {
            if (NativeLibrary.TryLoad(name, out var library))
            {
                return library;
            }
        }

        throw new PlatformNotSupportedException("The C library can't be loaded to open files without following symlinks");
    });

    [LibraryImport("kernel32.dll", EntryPoint = "CreateFileW", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
    private static partial SafeFileHandle CreateFile(
        string path, uint access, uint share, nint security, uint disposition, uint flags, nint template);

    [LibraryImport("kernel32.dll")]
    private static partial uint GetFileType(SafeFileHandle handle);

    /// <summary><c>NtCreateFile</c>, which opens a name relative to a directory's handle (<c>OBJECT_ATTRIBUTES.RootDirectory</c>).</summary>
    [LibraryImport("ntdll.dll")]
    private static unsafe partial int NtCreateFile(
        out nint handle, uint access, ObjectAttributes* attributes, IoStatusBlock* status, long* allocationSize,
        uint fileAttributes, uint share, uint disposition, uint options, nint extendedAttributes, uint extendedAttributesLength);

    [LibraryImport("ntdll.dll")]
    private static partial uint RtlNtStatusToDosError(int status);

    /// <summary><c>UNICODE_STRING</c>: its length and capacity in bytes, and its UTF-16 characters.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private unsafe struct UnicodeString
    {
        public ushort Length;
        public ushort MaximumLength;
        public char* Buffer;
    }

    /// <summary><c>OBJECT_ATTRIBUTES</c>: a name, relative to a directory's handle, and how to open it.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private unsafe struct ObjectAttributes
    {
        public uint Length;
        public nint RootDirectory;
        public UnicodeString* ObjectName;
        public uint Attributes;
        public nint SecurityDescriptor;
        public nint SecurityQualityOfService;
    }

    /// <summary><c>IO_STATUS_BLOCK</c>: a status (or pointer) and what was done.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private struct IoStatusBlock
    {
        public nint Status;
        public nuint Information;
    }
}
