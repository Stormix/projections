package projections.spring;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Names the files on the runtime classpath without where the build or the user's caches put them, because that
 * differs between machines and runs. A file in a classpath directory is named relative to it
 * ({@code file [/repo/target/classes/messages.properties]} is {@code file [messages.properties]}) and a jar by its file
 * name ({@code URL [jar:file:/home/me/.m2/repository/…/common.jar!/messages.properties]} is
 * {@code URL [jar:common.jar!/messages.properties]}).
 */
final class ClasspathNames {
    /** Each way a message can spell a classpath entry, longest first so a nested entry is replaced whole, and its replacement. */
    private final List<Map.Entry<Pattern, String>> replacements;

    private ClasspathNames(List<Map.Entry<Pattern, String>> replacements) {
        this.replacements = replacements;
    }

    /**
     * The entries of {@code java.class.path}: the application's class and resource directories, and the jars or
     * directories of its build's other modules (Gradle subprojects, Maven modules) and of its dependencies.
     */
    static ClasspathNames ofRuntime() {
        List<Path> entries = new ArrayList<>();
        for (String entry : System.getProperty("java.class.path", "").split(File.pathSeparator)) {
            try {
                if (!entry.isEmpty()) entries.add(Path.of(entry));
            } catch (RuntimeException ignored) {
                // An entry that is not a path names no file.
            }
        }
        return of(entries);
    }

    /**
     * Each directory and file is spelled as given and as resolved, with native and URL separators, and as a URL path
     * ({@code /C:/…} on Windows); a jar also inside a {@code jar:file:} URL. A spelling also matches with any of its
     * characters percent-encoded, in either case, because encoders differ: the class loader's resource URLs spell
     * {@code a=b[1]} as {@code a%3db%5b1%5d}, and {@link File#toURI()} and {@link Path#toUri()} as {@code a=b%5B1%5D}.
     */
    static ClasspathNames of(List<Path> entries) {
        Map<String, String> replacements = new TreeMap<>(Comparator.comparingInt(String::length).reversed().thenComparing(Comparator.naturalOrder()));
        for (Path entry : entries) {
            boolean directory = Files.isDirectory(entry);
            if (!directory && !Files.isRegularFile(entry)) continue;
            String name = directory ? "" : entry.getFileName().toString();
            for (Path spelling : spellings(entry)) {
                // The filesystem root is a prefix of every path, not where the build put anything.
                if (spelling.getParent() == null) continue;
                String text = spelling.toString();
                String url = urlPath(spelling);
                if (directory) {
                    replacements.put(text + File.separator, "");
                    replacements.put(text.replace(File.separatorChar, '/') + "/", "");
                    if (url != null) replacements.put(url.endsWith("/") ? url : url + "/", "");
                } else {
                    replacements.put(text, name);
                    replacements.put(text.replace(File.separatorChar, '/'), name);
                    if (url != null) {
                        replacements.put(url, name);
                        replacements.put("jar:file:" + url + "!/", "jar:" + name + "!/");
                        replacements.put("jar:file://" + url + "!/", "jar:" + name + "!/");
                    }
                }
            }
        }
        List<Map.Entry<Pattern, String>> patterns = new ArrayList<>();
        for (Map.Entry<String, String> replacement : replacements.entrySet()) {
            patterns.add(Map.entry(anyEncoding(replacement.getKey()), Matcher.quoteReplacement(replacement.getValue())));
        }
        return new ClasspathNames(List.copyOf(patterns));
    }

    String apply(String message) {
        // A message without a separator names no path, and most condition messages name only classes and properties.
        if (message.indexOf('/') < 0 && message.indexOf(File.separatorChar) < 0) return message;
        String result = message;
        for (Map.Entry<Pattern, String> replacement : replacements) {
            result = replacement.getKey().matcher(result).replaceAll(replacement.getValue());
        }
        return result;
    }

    /** The entry as given (made absolute) and as resolved, which differ through a symbolic link such as macOS's /tmp. */
    private static List<Path> spellings(Path entry) {
        Set<Path> spellings = new LinkedHashSet<>(List.of(entry.toAbsolutePath().normalize()));
        try {
            spellings.add(entry.toRealPath());
        } catch (IOException | RuntimeException ignored) {
            // An entry that cannot be resolved is only spelled as given.
        }
        return List.copyOf(spellings);
    }

    /** The path as a {@code file:} URL names it, decoded; it starts with {@code /}, also on Windows. */
    private static String urlPath(Path path) {
        try {
            String url = path.toFile().toURI().getPath();
            return url == null || url.isEmpty() || "/".equals(url) ? null : url;
        } catch (RuntimeException ignored) {
            // A path without a URL spelling is only spelled natively.
            return null;
        }
    }

    /** Matches {@code text} with any character but a letter, digit or {@code /} also percent-encoded as UTF-8, in either case. */
    static Pattern anyEncoding(String text) {
        StringBuilder pattern = new StringBuilder();
        text.codePoints().forEach(codePoint -> {
            String character = Character.toString(codePoint);
            if (codePoint < 0x80 && (Character.isLetterOrDigit(codePoint) || codePoint == '/')) {
                pattern.append(character);
                return;
            }
            pattern.append("(?:").append(Pattern.quote(character));
            pattern.append('|');
            for (byte value : character.getBytes(StandardCharsets.UTF_8)) {
                pattern.append('%').append(hexDigit((value >> 4) & 0xF)).append(hexDigit(value & 0xF));
            }
            pattern.append(')');
        });
        return Pattern.compile(pattern.toString());
    }

    private static String hexDigit(int value) {
        char digit = Character.forDigit(value, 16);
        return Character.isLetter(digit) ? "[" + digit + Character.toUpperCase(digit) + "]" : String.valueOf(digit);
    }
}
