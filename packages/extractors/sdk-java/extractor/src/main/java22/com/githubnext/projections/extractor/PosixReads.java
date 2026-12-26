package com.githubnext.projections.extractor;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemoryLayout;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.StructLayout;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.VarHandle;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Reading a file below a directory on Linux and macOS as the other SDKs do: the directory is opened, then each segment
 * relative to the one before it with {@code openat(O_NOFOLLOW)}, which refuses a symlink at every component, even one
 * swapped in after the path was checked. Every open is {@code O_NONBLOCK}, so a FIFO swapped in returns at once, and
 * the file opened is checked to be a regular file through its descriptor before it is read.
 */
@SuppressWarnings("restricted")
final class PosixReads {
    /**
     * This platform's {@code open} flags and constants, which differ between Linux's architectures and macOS: where its
     * descriptors are named as files ({@code /proc/self/fd} on Linux, {@code /dev/fd} on macOS), so the JDK can read
     * an opened file's attributes without {@code fstat}'s platform-specific struct.
     */
    record Flags(int directory, int noFollow, int nonBlock, int closeOnExec, int currentDirectory, int loop, String descriptors) {
        /** Linux on x64. */
        static final Flags LINUX_X64 = new Flags(0x10000, 0x20000, 0x800, 0x80000, -100, 40, "/proc/self/fd/");
        /** Linux on Arm, whose {@code O_DIRECTORY} and {@code O_NOFOLLOW} differ from x64's. */
        static final Flags LINUX_ARM64 = new Flags(0x4000, 0x8000, 0x800, 0x80000, -100, 40, "/proc/self/fd/");
        /** macOS, on Intel and Apple silicon alike. */
        static final Flags MACOS = new Flags(0x100000, 0x100, 0x4, 0x1000000, -2, 62, "/dev/fd/");

        /** This platform's flags, or null where there are none. */
        static Flags current() {
            String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
            String arch = System.getProperty("os.arch", "");
            boolean x64 = arch.equals("amd64") || arch.equals("x86_64");
            boolean arm64 = arch.equals("aarch64");
            if (os.equals("linux") && x64) {
                return LINUX_X64;
            } else if (os.equals("linux") && arm64) {
                return LINUX_ARM64;
            } else if (os.startsWith("mac") && (x64 || arm64)) {
                return MACOS;
            } else {
                return null;
            }
        }
    }

    /** {@code ENOENT}, the same on Linux and macOS. */
    private static final int NO_ENTRY = 2;
    /** {@code EINTR}, the same on Linux and macOS. */
    private static final int INTERRUPTED = 4;
    /** {@code ENOTDIR}, the same on Linux and macOS. */
    private static final int NOT_A_DIRECTORY = 20;
    /** How much of a file one read takes. */
    private static final int READ_CHUNK_BYTES = 64 * 1024;

    private static final Linker LINKER = Linker.nativeLinker();
    private static final StructLayout CALL_STATE = Linker.Option.captureStateLayout();
    private static final VarHandle ERRNO = CALL_STATE.varHandle(MemoryLayout.PathElement.groupElement("errno"));
    /** {@code int openat(int dirfd, const char *path, int flags, ...)}, its one variadic argument the unused mode. */
    private static final MethodHandle OPENAT = LINKER.downcallHandle(
            LINKER.defaultLookup().find("openat").orElseThrow(),
            FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT),
            Linker.Option.firstVariadicArg(3),
            Linker.Option.captureCallState("errno"));
    /** {@code ssize_t read(int fd, void *buffer, size_t count)}. */
    private static final MethodHandle READ = LINKER.downcallHandle(
            LINKER.defaultLookup().find("read").orElseThrow(),
            FunctionDescriptor.of(JAVA_LONG, JAVA_INT, ADDRESS, JAVA_LONG),
            Linker.Option.captureCallState("errno"));
    /** {@code int close(int fd)}. */
    private static final MethodHandle CLOSE = LINKER.downcallHandle(
            LINKER.defaultLookup().find("close").orElseThrow(), FunctionDescriptor.of(JAVA_INT, JAVA_INT));

    private PosixReads() {}

    /** The bytes of the regular file {@code segments} names under {@code root}, at most {@code maxBytes}. */
    static byte[] read(Flags flags, Path root, List<String> segments, Path shown, int maxBytes) throws IOException {
        List<Integer> opened = new ArrayList<>();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment state = arena.allocate(CALL_STATE);
            int always = flags.nonBlock() | flags.closeOnExec();
            // The root itself may be a link, as the request gives it; nothing below it may be.
            int directory = open(arena, state, flags, flags.currentDirectory(), root.toAbsolutePath().toString(),
                    flags.directory() | always, shown);
            opened.add(directory);
            Path at = root;
            for (String segment : segments.subList(0, segments.size() - 1)) {
                directory = open(arena, state, flags, directory, segment, flags.directory() | flags.noFollow() | always, shown);
                opened.add(directory);
                at = at.resolve(segment);
                NativeReads.directoryOpened(at);
            }
            int file = open(arena, state, flags, directory, segments.get(segments.size() - 1), flags.noFollow() | always, shown);
            opened.add(file);
            BasicFileAttributes attributes =
                    Files.readAttributes(Path.of(flags.descriptors() + file), BasicFileAttributes.class);
            if (!attributes.isRegularFile()) {
                throw new IOException("Not a regular file: " + shown);
            }
            return readAll(arena, state, file, shown, maxBytes);
        } finally {
            for (int descriptor : opened) {
                close(descriptor);
            }
        }
    }

    /** Opens {@code name} relative to the directory {@code at}, saying why it can't. */
    private static int open(Arena arena, MemorySegment state, Flags flags, int at, String name, int how, Path shown)
            throws IOException {
        int descriptor;
        try {
            descriptor = (int) OPENAT.invokeExact(state, at, arena.allocateFrom(name), how, 0);
        } catch (Throwable unexpected) {
            throw new IOException("Cannot open " + shown, unexpected);
        }
        if (descriptor >= 0) {
            return descriptor;
        }
        int error = (int) ERRNO.get(state, 0L);
        if (error == flags.loop()) {
            throw new FileSystemException(shown.toString(), null, "a symlink, which reads never follow");
        } else if (error == NOT_A_DIRECTORY) {
            // Linux says this of a symlink opened as a directory without following it, too. The wording is the
            // SecureDirectoryStream walk's for a FIFO or another file where a directory should be.
            throw new IOException("Not a regular file or directory: " + shown
                    + ": a parent is a symlink, which reads never follow, or isn't a directory");
        } else if (error == NO_ENTRY) {
            throw new NoSuchFileException(shown.toString());
        } else {
            throw new IOException("Cannot open " + shown + " (errno " + error + ")");
        }
    }

    /** All of the file {@code descriptor}, failing past {@code maxBytes}: the file may grow while it is read. */
    private static byte[] readAll(Arena arena, MemorySegment state, int descriptor, Path shown, int maxBytes)
            throws IOException {
        MemorySegment buffer = arena.allocate(READ_CHUNK_BYTES);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        while (true) {
            long count;
            try {
                count = (long) READ.invokeExact(state, descriptor, buffer, (long) READ_CHUNK_BYTES);
            } catch (Throwable unexpected) {
                throw new IOException("Cannot read " + shown, unexpected);
            }
            if (count == 0) {
                return bytes.toByteArray();
            } else if (count < 0 && (int) ERRNO.get(state, 0L) == INTERRUPTED) {
                continue;
            } else if (count < 0) {
                throw new IOException("Cannot read " + shown + " (errno " + (int) ERRNO.get(state, 0L) + ")");
            }
            bytes.write(buffer.asSlice(0, count).toArray(JAVA_BYTE));
            if (bytes.size() > maxBytes) {
                throw new IOException(shown + " exceeded " + maxBytes + " bytes while reading");
            }
        }
    }

    private static void close(int descriptor) {
        try {
            int ignored = (int) CLOSE.invokeExact(descriptor);
        } catch (Throwable unexpected) {
            throw new IllegalStateException(unexpected);
        }
    }
}
