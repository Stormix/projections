package com.githubnext.projections.extractor;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URISyntaxException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;

/**
 * The SDK's tests' runner, with the JDK alone: every {@link Test} method of every {@code *Test} class compiled beside it,
 * whose {@code Class.method} name holds the filter given as the first argument. It prints each test's result and exits
 * 1 when one failed.
 */
public final class TestRunner {
    /** A test: a method with no parameters, which fails by throwing. */
    @Retention(RetentionPolicy.RUNTIME)
    @Target(ElementType.METHOD)
    public @interface Test {}

    /** How much of a failure's first line the summary after the tests repeats. */
    private static final int SUMMARY_CHARACTERS = 200;

    private TestRunner() {}

    /**
     * Runs the tests.
     *
     * @param args the filter, when there is one
     * @throws Exception the tests can't be found
     */
    public static void main(String[] args) throws Exception {
        String filter = args.length > 0 ? args[0] : "";
        int ran = 0;
        List<String> failed = new ArrayList<>();
        for (Class<?> type : testClasses()) {
            Method[] methods = type.getDeclaredMethods();
            java.util.Arrays.sort(methods, Comparator.comparing(Method::getName));
            for (Method method : methods) {
                String name = type.getSimpleName() + "." + method.getName();
                if (!method.isAnnotationPresent(Test.class) || !name.contains(filter)) {
                    continue;
                }
                ran++;
                try {
                    method.setAccessible(true);
                    Object instance = Modifier.isStatic(method.getModifiers()) ? null : type.getDeclaredConstructor().newInstance();
                    method.invoke(instance);
                    System.out.println("ok " + name);
                } catch (InvocationTargetException thrown) {
                    failed.add(name + ": " + firstLine(String.valueOf(thrown.getCause())));
                    System.out.println("FAIL " + name + ": " + thrown.getCause());
                    thrown.getCause().printStackTrace(System.out);
                }
            }
        }
        // Each failure again, last, where the end of the output a caller keeps still shows it.
        failed.forEach(failure -> System.out.println("FAIL " + failure));
        System.out.println(ran + " tests, " + (ran - failed.size()) + " passed, " + failed.size() + " failed");
        if (ran == 0 && !filter.isEmpty()) {
            System.out.println("No test's name holds " + filter);
            System.exit(1);
        }
        System.exit(failed.isEmpty() ? 0 : 1);
    }

    /** The first line of {@code text}, at most {@link #SUMMARY_CHARACTERS} characters. */
    private static String firstLine(String text) {
        String line = text.lines().findFirst().orElse("");
        return line.length() > SUMMARY_CHARACTERS ? line.substring(0, SUMMARY_CHARACTERS) + "..." : line;
    }

    /** Every {@code *Test} class in the directory this class was loaded from. */
    private static List<Class<?>> testClasses() throws URISyntaxException, ClassNotFoundException {
        Path root = Path.of(TestRunner.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        List<Class<?>> classes = new ArrayList<>();
        try (Stream<Path> files = Files.walk(root)) {
            for (Path file : files.sorted().toList()) {
                String relative = root.relativize(file).toString().replace(java.io.File.separatorChar, '.');
                if (relative.endsWith("Test.class")) {
                    classes.add(Class.forName(relative.substring(0, relative.length() - ".class".length())));
                }
            }
        } catch (IOException unreadable) {
            throw new UncheckedIOException(unreadable);
        }
        return classes;
    }

    /**
     * Fails unless {@code actual} equals {@code expected}.
     *
     * @param expected what it should be
     * @param actual what it is
     */
    public static void assertEqual(Object expected, Object actual) {
        if (!Objects.equals(expected, actual)) {
            throw new AssertionError("expected " + expected + ", got " + actual);
        }
    }

    /**
     * Fails unless {@code condition} holds.
     *
     * @param condition the condition
     * @param message what it means
     */
    public static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    /** What a test runs that should throw. */
    @FunctionalInterface
    public interface Throwing {
        /**
         * Runs it.
         *
         * @throws Exception what it throws
         */
        void run() throws Exception;
    }

    /**
     * Fails unless {@code run} throws an exception of {@code type}.
     *
     * @param <T> the type
     * @param type the type
     * @param run what should throw
     * @return what it threw
     */
    public static <T extends Throwable> T assertThrows(Class<T> type, Throwing run) {
        try {
            run.run();
        } catch (Throwable thrown) {
            if (type.isInstance(thrown)) {
                return type.cast(thrown);
            }
            throw new AssertionError("expected " + type.getName() + ", got " + thrown, thrown);
        }
        throw new AssertionError("expected " + type.getName() + ", got nothing");
    }
}
