package com.githubnext.projections.extractor;

import java.util.List;
import java.util.Locale;

/** The file names Windows can't create, which {@link RepositoryPaths#windowsReason} says why of. */
final class WindowsNames {
    /** The printable characters Windows doesn't allow in a file name. */
    private static final String FORBIDDEN_ON_WINDOWS = "<>:\"|?*\\";

    /** The device names Windows reserves, whatever extension follows them. */
    private static final List<String> DEVICES = List.of("CON", "PRN", "AUX", "NUL");

    /** The device names Windows reserves with a digit after them. */
    private static final List<String> NUMBERED_DEVICES = List.of("COM", "LPT");

    /** The digits that make {@link #NUMBERED_DEVICES} device names, superscripts included. */
    private static final List<String> DEVICE_DIGITS = List.of("1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³");

    private WindowsNames() {}

    /**
     * Why Windows can't create {@code fileName} (a {@code /}-separated path), or null when it can: a character it
     * doesn't allow in file names, a trailing dot or space it would drop, or a reserved device name. It answers the same
     * on every platform.
     *
     */
    static String reason(String fileName) {
        for (String segment : fileName.split("/", -1)) {
            for (int at = 0; at < segment.length(); at++) {
                char character = segment.charAt(at);
                if (character < ' ' || FORBIDDEN_ON_WINDOWS.indexOf(character) >= 0) {
                    return "Windows doesn't allow " + quoted(character) + " in file names";
                }
            }
            if (segment.endsWith(".") || segment.endsWith(" ")) {
                return "Windows drops a trailing dot or space from file names";
            }
            String stem = segment.split("\\.", -1)[0];
            // Windows ignores the ASCII spaces after a device name, and no other space.
            while (stem.endsWith(" ")) {
                stem = stem.substring(0, stem.length() - 1);
            }
            if (deviceName(stem)) {
                return stem + " is a reserved device name on Windows";
            }
        }
        return null;
    }

    /** Whether {@code stem}, a file name without its extensions, is a device name Windows reserves. */
    private static boolean deviceName(String stem) {
        if (stem.length() < 3 || !stem.substring(0, 3).chars().allMatch(character -> character < 0x80)) {
            return false;
        }
        String upper = stem.toUpperCase(Locale.ROOT);
        if (DEVICES.contains(upper)) {
            return true;
        }
        return NUMBERED_DEVICES.contains(upper.substring(0, 3)) && DEVICE_DIGITS.contains(stem.substring(3));
    }

    /** {@code character} quoted as Rust's {@code {:?}} writes a character, as every SDK says it. */
    private static String quoted(char character) {
        switch (character) {
            case '\t':
                return "'\\t'";
            case '\r':
                return "'\\r'";
            case '\n':
                return "'\\n'";
            case '\0':
                return "'\\0'";
            case '\\':
                return "'\\\\'";
            default:
                return character < ' ' ? "'\\u{" + Integer.toHexString(character) + "}'" : "'" + character + "'";
        }
    }
}
