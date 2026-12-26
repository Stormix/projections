package com.githubnext.projections.extractor;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_SHORT;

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
import java.nio.file.Path;

/**
 * Turns a directory into a junction in place, as another process could while a read holds it: {@code CreateFileW} on
 * the directory itself, then {@code DeviceIoControl(FSCTL_SET_REPARSE_POINT)} with a mount point's reparse data.
 */
@SuppressWarnings("restricted")
final class Junctions {
    /** {@code GENERIC_WRITE}, which setting a reparse point needs. */
    private static final int GENERIC_WRITE = 0x40000000;
    /** {@code FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE}: alongside the read's own handle. */
    private static final int SHARE_ALL = 0x1 | 0x2 | 0x4;
    private static final int OPEN_EXISTING = 3;
    /** {@code FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT}. */
    private static final int DIRECTORY_ITSELF = 0x02000000 | 0x00200000;
    private static final int FSCTL_SET_REPARSE_POINT = 0x000900A4;
    private static final int IO_REPARSE_TAG_MOUNT_POINT = 0xA0000003;
    /** The reparse data's header before its path buffer: tag, length, reserved, and four name offsets and lengths. */
    private static final int HEADER_BYTES = 16;
    /** The mount point's fields counted in its reparse data length: the four name offsets and lengths. */
    private static final int NAME_FIELDS_BYTES = 8;

    private static final Linker LINKER = Linker.nativeLinker();
    private static final SymbolLookup KERNEL32 = SymbolLookup.libraryLookup("kernel32", Arena.global());
    private static final StructLayout CALL_STATE = Linker.Option.captureStateLayout();
    private static final VarHandle LAST_ERROR = CALL_STATE.varHandle(MemoryLayout.PathElement.groupElement("GetLastError"));
    private static final MethodHandle CREATE_FILE = LINKER.downcallHandle(
            KERNEL32.find("CreateFileW").orElseThrow(),
            FunctionDescriptor.of(ADDRESS, ADDRESS, JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT, ADDRESS),
            Linker.Option.captureCallState("GetLastError"));
    private static final MethodHandle DEVICE_IO_CONTROL = LINKER.downcallHandle(
            KERNEL32.find("DeviceIoControl").orElseThrow(),
            FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, ADDRESS),
            Linker.Option.captureCallState("GetLastError"));
    private static final MethodHandle CLOSE_HANDLE =
            LINKER.downcallHandle(KERNEL32.find("CloseHandle").orElseThrow(), FunctionDescriptor.of(JAVA_INT, ADDRESS));

    private Junctions() {}

    /** Turns the empty {@code directory} into a mount point (a junction) to {@code target}, in place. */
    static void mountPoint(Path directory, Path target) throws IOException {
        String print = target.toAbsolutePath().normalize().toString();
        String substitute = "\\??\\" + print;
        int substituteBytes = substitute.length() * 2;
        int printBytes = print.length() * 2;
        int pathBytes = substituteBytes + 2 + printBytes + 2;
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment state = arena.allocate(CALL_STATE);
            MemorySegment handle = (MemorySegment) CREATE_FILE.invokeExact(state,
                    arena.allocateFrom(directory.toAbsolutePath().toString(), StandardCharsets.UTF_16LE), GENERIC_WRITE,
                    SHARE_ALL, MemorySegment.NULL, OPEN_EXISTING, DIRECTORY_ITSELF, MemorySegment.NULL);
            if (handle.address() == -1L) {
                throw new IOException("Cannot open " + directory + " (Windows error " + (int) LAST_ERROR.get(state, 0L) + ")");
            }
            try {
                MemorySegment data = arena.allocate(HEADER_BYTES + pathBytes);
                data.set(JAVA_INT, 0, IO_REPARSE_TAG_MOUNT_POINT);
                data.set(JAVA_SHORT, 4, (short) (NAME_FIELDS_BYTES + pathBytes));
                data.set(JAVA_SHORT, 8, (short) 0);
                data.set(JAVA_SHORT, 10, (short) substituteBytes);
                data.set(JAVA_SHORT, 12, (short) (substituteBytes + 2));
                data.set(JAVA_SHORT, 14, (short) printBytes);
                MemorySegment.copy(arena.allocateFrom(substitute, StandardCharsets.UTF_16LE), 0, data, HEADER_BYTES, substituteBytes);
                MemorySegment.copy(arena.allocateFrom(print, StandardCharsets.UTF_16LE), 0, data,
                        HEADER_BYTES + substituteBytes + 2, printBytes);
                int done = (int) DEVICE_IO_CONTROL.invokeExact(state, handle, FSCTL_SET_REPARSE_POINT, data,
                        (int) data.byteSize(), MemorySegment.NULL, 0, arena.allocate(JAVA_INT), MemorySegment.NULL);
                if (done == 0) {
                    throw new IOException("Cannot turn " + directory + " into a junction (Windows error "
                            + (int) LAST_ERROR.get(state, 0L) + ")");
                }
            } finally {
                int ignored = (int) CLOSE_HANDLE.invokeExact(handle);
            }
        } catch (IOException | RuntimeException | Error failed) {
            throw failed;
        } catch (Throwable unexpected) {
            throw new IOException(unexpected);
        }
    }
}
