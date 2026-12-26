package com.githubnext.projections.extractor;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;
import static java.lang.foreign.ValueLayout.JAVA_SHORT;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemoryLayout;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.StructLayout;
import java.lang.foreign.SymbolLookup;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.VarHandle;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystemException;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Reading a file below a directory on Windows without following a reparse point (a symlink or a junction) at any
 * component: the root is opened, then each segment relative to the handle of the one before it with
 * {@code NtCreateFile}, never by a path from the root. Each is opened as itself ({@code FILE_OPEN_REPARSE_POINT}, and
 * {@code OBJ_DONT_REPARSE}), checked through its own handle, refused if it is a reparse point, and held open without
 * delete sharing until the file is read. A directory turned into a junction in place after it was checked can't
 * redirect the next open, which resolves one name inside the directory the held handle is. The file must be a file on
 * disk, not a directory, pipe or device.
 */
@SuppressWarnings("restricted")
final class WindowsReads {
    /** {@code FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE}: what a directory held open needs. */
    private static final int DIRECTORY_ACCESS = 0x1 | 0x20 | 0x80 | 0x100000;
    /** {@code GENERIC_READ | SYNCHRONIZE}. */
    private static final int FILE_ACCESS = 0x80000000 | 0x100000;
    /** {@code FILE_SHARE_READ | FILE_SHARE_WRITE}: never {@code FILE_SHARE_DELETE}, so a held directory can't move. */
    private static final int SHARE_ALL_BUT_DELETE = 0x1 | 0x2;
    /** {@code FILE_SHARE_READ}. */
    private static final int SHARE_READ = 0x1;
    /** {@code FILE_OPEN}: open what exists, never create. */
    private static final int FILE_OPEN = 1;
    /** {@code FILE_DIRECTORY_FILE}. */
    private static final int DIRECTORY_FILE = 0x1;
    /** {@code FILE_SYNCHRONOUS_IO_NONALERT}: reads complete before they return. */
    private static final int SYNCHRONOUS = 0x20;
    /** {@code FILE_NON_DIRECTORY_FILE}. */
    private static final int NON_DIRECTORY_FILE = 0x40;
    /** {@code FILE_OPEN_REPARSE_POINT}: open a reparse point itself, never what it points to. */
    private static final int OPEN_REPARSE_POINT = 0x200000;
    /** {@code OBJ_CASE_INSENSITIVE}, as Windows' own path opens are. */
    private static final int CASE_INSENSITIVE = 0x40;
    /** {@code OBJ_DONT_REPARSE}: fail rather than follow a reparse point while opening. */
    private static final int DONT_REPARSE = 0x1000;
    /** {@code CreateFileW}'s {@code OPEN_EXISTING}. */
    private static final int OPEN_EXISTING = 3;
    /** {@code FILE_FLAG_BACKUP_SEMANTICS}, which opening a directory with {@code CreateFileW} needs. */
    private static final int BACKUP_SEMANTICS = 0x02000000;
    /** {@code FILE_ATTRIBUTE_DIRECTORY}. */
    private static final int ATTRIBUTE_DIRECTORY = 0x10;
    /** {@code FILE_ATTRIBUTE_REPARSE_POINT}: a symlink, a junction or another reparse point. */
    private static final int ATTRIBUTE_REPARSE_POINT = 0x400;
    /** {@code FILE_TYPE_DISK}: a file on disk, not a pipe or a device. */
    private static final int FILE_TYPE_DISK = 1;
    /** {@code STATUS_OBJECT_NAME_NOT_FOUND} and {@code STATUS_OBJECT_PATH_NOT_FOUND}. */
    private static final List<Integer> NOT_FOUND = List.of(0xC0000034, 0xC000003A);
    /** {@code STATUS_NOT_A_DIRECTORY}. */
    private static final int NOT_A_DIRECTORY = 0xC0000103;
    /** {@code STATUS_FILE_IS_A_DIRECTORY}. */
    private static final int IS_A_DIRECTORY = 0xC00000BA;
    /** {@code STATUS_REPARSE_POINT_ENCOUNTERED}, what {@code OBJ_DONT_REPARSE} answers for a reparse point. */
    private static final int REPARSE_POINT_ENCOUNTERED = 0xC000050B;
    /** The size of {@code BY_HANDLE_FILE_INFORMATION}, whose first field is the attributes. */
    private static final int FILE_INFORMATION_BYTES = 52;
    /** How much of a file one read takes. */
    private static final int READ_CHUNK_BYTES = 64 * 1024;

    /** {@code UNICODE_STRING}: its length and capacity in bytes, and its UTF-16 characters. */
    private static final StructLayout UNICODE_STRING = MemoryLayout.structLayout(
            JAVA_SHORT.withName("Length"),
            JAVA_SHORT.withName("MaximumLength"),
            MemoryLayout.paddingLayout(4),
            ADDRESS.withName("Buffer"));
    /** {@code OBJECT_ATTRIBUTES}: a name, relative to a directory's handle, and how to open it. */
    private static final StructLayout OBJECT_ATTRIBUTES = MemoryLayout.structLayout(
            JAVA_INT.withName("Length"),
            MemoryLayout.paddingLayout(4),
            ADDRESS.withName("RootDirectory"),
            ADDRESS.withName("ObjectName"),
            JAVA_INT.withName("Attributes"),
            MemoryLayout.paddingLayout(4),
            ADDRESS.withName("SecurityDescriptor"),
            ADDRESS.withName("SecurityQualityOfService"));
    /** {@code IO_STATUS_BLOCK}: a status (or pointer) and what was done. */
    private static final StructLayout IO_STATUS_BLOCK =
            MemoryLayout.structLayout(JAVA_LONG.withName("Status"), JAVA_LONG.withName("Information"));

    private static final Linker LINKER = Linker.nativeLinker();
    private static final SymbolLookup KERNEL32 = SymbolLookup.libraryLookup("kernel32", Arena.global());
    private static final SymbolLookup NTDLL = SymbolLookup.libraryLookup("ntdll", Arena.global());
    private static final StructLayout CALL_STATE = Linker.Option.captureStateLayout();
    private static final VarHandle LAST_ERROR = CALL_STATE.varHandle(MemoryLayout.PathElement.groupElement("GetLastError"));
    private static final MethodHandle CREATE_FILE = LINKER.downcallHandle(
            KERNEL32.find("CreateFileW").orElseThrow(),
            FunctionDescriptor.of(ADDRESS, ADDRESS, JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT, ADDRESS),
            Linker.Option.captureCallState("GetLastError"));
    /** {@code NTSTATUS NtCreateFile(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES, PIO_STATUS_BLOCK, PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG)}. */
    private static final MethodHandle NT_CREATE_FILE = LINKER.downcallHandle(
            NTDLL.find("NtCreateFile").orElseThrow(),
            FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, ADDRESS, ADDRESS, JAVA_INT, JAVA_INT, JAVA_INT,
                    JAVA_INT, ADDRESS, JAVA_INT));
    private static final MethodHandle FILE_INFORMATION = LINKER.downcallHandle(
            KERNEL32.find("GetFileInformationByHandle").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS));
    private static final MethodHandle FILE_TYPE =
            LINKER.downcallHandle(KERNEL32.find("GetFileType").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS));
    private static final MethodHandle READ_FILE = LINKER.downcallHandle(
            KERNEL32.find("ReadFile").orElseThrow(),
            FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, JAVA_INT, ADDRESS, ADDRESS),
            Linker.Option.captureCallState("GetLastError"));
    private static final MethodHandle CLOSE_HANDLE =
            LINKER.downcallHandle(KERNEL32.find("CloseHandle").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS));

    private WindowsReads() {}

    /** The bytes of the regular file {@code segments} names under {@code root}, at most {@code maxBytes}. */
    static byte[] read(Path root, List<String> segments, Path shown, int maxBytes) throws IOException {
        List<MemorySegment> held = new ArrayList<>();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment information = arena.allocate(FILE_INFORMATION_BYTES);
            // The root itself may be a link, as the request gives it; nothing below it may be.
            MemorySegment directory = openRoot(arena, longPath(root.toAbsolutePath().normalize().toString()), shown);
            held.add(directory);
            Path at = root;
            for (String segment : segments.subList(0, segments.size() - 1)) {
                directory = openBeneath(arena, directory, segment, DIRECTORY_ACCESS, SHARE_ALL_BUT_DELETE, DIRECTORY_FILE, shown);
                held.add(directory);
                int attributes = attributes(directory, information, shown);
                if ((attributes & ATTRIBUTE_REPARSE_POINT) != 0) {
                    throw new FileSystemException(shown.toString(), null, "a symlink or junction, which reads never follow");
                } else if ((attributes & ATTRIBUTE_DIRECTORY) == 0) {
                    throw new IOException("Not a regular file or directory: " + shown + ": a parent isn't a directory");
                }
                at = at.resolve(segment);
                NativeReads.directoryOpened(at);
            }
            String name = segments.get(segments.size() - 1);
            MemorySegment file = openBeneath(arena, directory, name, FILE_ACCESS, SHARE_READ, NON_DIRECTORY_FILE, shown);
            held.add(file);
            int attributes = attributes(file, information, shown);
            if ((attributes & ATTRIBUTE_REPARSE_POINT) != 0) {
                throw new FileSystemException(shown.toString(), null, "a symlink or junction, which reads never follow");
            } else if ((attributes & ATTRIBUTE_DIRECTORY) != 0 || (int) call(FILE_TYPE, file) != FILE_TYPE_DISK) {
                throw new IOException("Not a regular file: " + shown);
            }
            return readAll(arena, file, shown, maxBytes);
        } finally {
            for (MemorySegment handle : held.reversed()) {
                call(CLOSE_HANDLE, handle);
            }
        }
    }

    /** {@code path} as Windows reads a path of any length: {@code \\?\C:\...}, or {@code \\?\UNC\server\...}. */
    static String longPath(String path) {
        if (path.startsWith("\\\\?\\")) {
            return path;
        } else if (path.startsWith("\\\\")) {
            return "\\\\?\\UNC\\" + path.substring(2);
        } else {
            return "\\\\?\\" + path;
        }
    }

    /** Opens the root directory, following a link it may be, and holds it without delete sharing. */
    private static MemorySegment openRoot(Arena arena, String path, Path shown) throws IOException {
        MemorySegment state = arena.allocate(CALL_STATE);
        MemorySegment handle;
        try {
            handle = (MemorySegment) CREATE_FILE.invokeExact(state, arena.allocateFrom(path, StandardCharsets.UTF_16LE),
                    DIRECTORY_ACCESS, SHARE_ALL_BUT_DELETE, MemorySegment.NULL, OPEN_EXISTING, BACKUP_SEMANTICS,
                    MemorySegment.NULL);
        } catch (Throwable unexpected) {
            throw new IOException("Cannot open " + shown, unexpected);
        }
        if (handle.address() == -1L) {
            throw new IOException("Cannot open the repository's root for " + shown + " (Windows error "
                    + (int) LAST_ERROR.get(state, 0L) + ")");
        }
        return handle;
    }

    /**
     * Opens {@code name}, one segment, relative to the directory {@code parent} has open, as itself: a reparse point
     * is opened, never followed, and then refused by the caller's check of its attributes.
     */
    private static MemorySegment openBeneath(
            Arena arena, MemorySegment parent, String name, int access, int share, int kind, Path shown) throws IOException {
        MemorySegment characters = arena.allocateFrom(name, StandardCharsets.UTF_16LE);
        MemorySegment unicode = arena.allocate(UNICODE_STRING);
        unicode.set(JAVA_SHORT, 0, (short) (name.length() * 2));
        unicode.set(JAVA_SHORT, 2, (short) (name.length() * 2 + 2));
        unicode.set(ADDRESS, UNICODE_STRING.byteOffset(MemoryLayout.PathElement.groupElement("Buffer")), characters);
        MemorySegment attributes = arena.allocate(OBJECT_ATTRIBUTES);
        attributes.set(JAVA_INT, 0, (int) OBJECT_ATTRIBUTES.byteSize());
        attributes.set(ADDRESS, offset("RootDirectory"), parent);
        attributes.set(ADDRESS, offset("ObjectName"), unicode);
        attributes.set(JAVA_INT, offset("Attributes"), CASE_INSENSITIVE | DONT_REPARSE);
        MemorySegment handle = arena.allocate(ADDRESS);
        MemorySegment status = arena.allocate(IO_STATUS_BLOCK);
        int result;
        try {
            result = (int) NT_CREATE_FILE.invokeExact(handle, access, attributes, status, MemorySegment.NULL, 0, share,
                    FILE_OPEN, kind | SYNCHRONOUS | OPEN_REPARSE_POINT, MemorySegment.NULL, 0);
        } catch (Throwable unexpected) {
            throw new IOException("Cannot open " + shown, unexpected);
        }
        if (result == 0) {
            return handle.get(ADDRESS, 0);
        } else if (NOT_FOUND.contains(result)) {
            throw new NoSuchFileException(shown.toString());
        } else if (result == REPARSE_POINT_ENCOUNTERED) {
            throw new FileSystemException(shown.toString(), null, "a symlink or junction, which reads never follow");
        } else if (result == NOT_A_DIRECTORY) {
            throw new IOException("Not a regular file or directory: " + shown + ": a parent isn't a directory");
        } else if (result == IS_A_DIRECTORY) {
            throw new IOException("Not a regular file: " + shown);
        } else {
            throw new IOException("Cannot open " + shown + " (NTSTATUS 0x" + Integer.toHexString(result) + ")");
        }
    }

    private static long offset(String field) {
        return OBJECT_ATTRIBUTES.byteOffset(MemoryLayout.PathElement.groupElement(field));
    }

    /** The attributes of the file or directory {@code handle} has open. */
    private static int attributes(MemorySegment handle, MemorySegment information, Path shown) throws IOException {
        if ((int) call(FILE_INFORMATION, handle, information) == 0) {
            throw new IOException("Cannot read the attributes of " + shown);
        }
        return information.get(JAVA_INT, 0);
    }

    /** All of the file {@code handle}, failing past {@code maxBytes}: the file may grow while it is read. */
    private static byte[] readAll(Arena arena, MemorySegment handle, Path shown, int maxBytes) throws IOException {
        MemorySegment state = arena.allocate(CALL_STATE);
        MemorySegment buffer = arena.allocate(READ_CHUNK_BYTES);
        MemorySegment count = arena.allocate(JAVA_INT);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        while (true) {
            int read;
            try {
                read = (int) READ_FILE.invokeExact(state, handle, buffer, READ_CHUNK_BYTES, count, MemorySegment.NULL);
            } catch (Throwable unexpected) {
                throw new IOException("Cannot read " + shown, unexpected);
            }
            if (read == 0) {
                throw new IOException("Cannot read " + shown + " (Windows error " + (int) LAST_ERROR.get(state, 0L) + ")");
            }
            int got = count.get(JAVA_INT, 0);
            if (got == 0) {
                return bytes.toByteArray();
            }
            bytes.write(buffer.asSlice(0, got).toArray(JAVA_BYTE));
            if (bytes.size() > maxBytes) {
                throw new IOException(shown + " exceeded " + maxBytes + " bytes while reading");
            }
        }
    }

    /** Calls a function that sets no error this reads, failing only on a bug. */
    private static Object call(MethodHandle function, Object... arguments) {
        try {
            return function.invokeWithArguments(arguments);
        } catch (Throwable unexpected) {
            throw new IllegalStateException(unexpected);
        }
    }
}
