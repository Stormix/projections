package projections.spring.launch;

import java.io.IOException;
import java.io.PrintStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import org.springframework.boot.SpringApplicationHook;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * The shared launch of a Projections Spring helper: the helper's process ({@link #main}) and the start of the
 * application ({@link #run}). The application's own main method runs under a {@link SpringApplicationHook} (the
 * mechanism Spring Boot's AOT processing uses), with every property the extractor gives first in its environment, eager
 * beans, and the beans that change a database left uninitialized ({@link Databases}); {@link Start} says the rest.
 *
 * <pre>{@code
 * public static void main(String[] args) throws IOException {
 *     Launch.main(args, options -> Launch.run(options, Start.defaults(), launched -> read(launched.context())));
 * }
 * }</pre>
 */
public final class Launch {
    /**
     * The stderr line that precedes the helper's diagnosis of its failure, the last thing it writes. The extractor
     * reports the line after it as its own error, so neither the application's logging and stack traces before it nor
     * the build's warnings can stand in for it.
     */
    public static final String FAILURE_MARKER = "Projections.Spring failure:";

    /** A line break and the spaces around it, which the diagnosis replaces with one space to stay on one line. */
    private static final Pattern LINE_BREAK = Pattern.compile("\\s*\\R\\s*");

    private Launch() {}

    /**
     * The launch's options, as the extractor passes them. {@code properties} are every property the application
     * starts with, {@code withoutServices} the defaults among them that keep it from starting or reaching its services,
     * and {@code arguments} the helper's own, after {@code --}.
     */
    public record Options(String mainClass, List<Path> classes, Map<String, Object> properties,
            Map<String, Object> withoutServices, List<String> arguments) {}

    /** What a helper writes for the extractor, on stdout. */
    @FunctionalInterface
    public interface Helper {
        String write(Options options) throws Failure;
    }

    /** What a helper reads of the started application. */
    @FunctionalInterface
    public interface Reader<T> {
        T read(Launched launched) throws Failure;
    }

    /**
     * The started application: its main class, its context, and the beans whose database initialization didn't run.
     * {@code factory} is the launch's bean factory, or null when the application keeps its web type and so Spring's.
     */
    public record Launched(Class<?> application, ConfigurableApplicationContext context, LaunchBeanFactory factory,
            Set<String> uninitialized) {}

    /** A failure the helper diagnosed: its message, on one line, is the extractor's first error. */
    public static class Failure extends Exception {
        public Failure(String message, Throwable cause) { super(message, cause); }
        public Failure(String message) { super(message); }

        /** The failure's message on one line: the diagnosis the extractor reports. */
        public String diagnosis() {
            return LINE_BREAK.matcher(String.valueOf(getMessage()).strip()).replaceAll(" ");
        }
    }

    /**
     * The application's context failed to start: {@link #getCause} is why, and {@link #factory} the launch's bean
     * factory, when it was made, so a helper can diagnose the failure before it reports Spring's.
     */
    public static final class ContextFailure extends Failure {
        private final transient Class<?> application;
        private final transient LaunchBeanFactory factory;

        ContextFailure(Class<?> application, Throwable cause, LaunchBeanFactory factory) {
            super("Spring could not build " + application.getName() + "'s application context: " + describe(cause), cause);
            this.application = application;
            this.factory = factory;
        }

        public Class<?> application() { return application; }

        public LaunchBeanFactory factory() { return factory; }
    }

    /**
     * Runs a helper as its process: reads the launch's {@code args}, and writes what {@code helper} writes on stdout,
     * where the application may not log, then exits; a {@link Failure} is written after {@link #FAILURE_MARKER} on
     * stderr, and the process exits with 1.
     */
    public static void main(String[] args, Helper helper) throws IOException {
        PrintStream output = System.out;
        // The application logs to standard output; only the extraction may.
        System.setOut(System.err);
        try {
            String written = helper.write(options(args));
            output.print(written);
            output.flush();
            System.exit(0);
        } catch (Failure failure) {
            // Last, after everything the application wrote, so it survives a stderr cut to its end. One println, so
            // no other thread's output can come between the marker and the diagnosis.
            String separator = System.lineSeparator();
            System.err.println(separator + FAILURE_MARKER + separator + failure.diagnosis());
            System.err.flush();
            System.exit(1);
        }
    }

    /** The launch's options in {@code args}, then the helper's own after {@code --}. */
    public static Options options(String[] args) throws IOException {
        String mainClass = null;
        List<Path> classes = new ArrayList<>();
        Map<String, Object> properties = new LinkedHashMap<>();
        Map<String, Object> withoutServices = new LinkedHashMap<>();
        List<String> arguments = new ArrayList<>();
        for (int index = 0; index < args.length; index++) {
            switch (args[index]) {
                case "--main-class" -> mainClass = args[++index];
                case "--classes" -> classes.add(Path.of(args[++index]));
                case "--properties" -> read(Path.of(args[++index]), properties);
                case "--without-services" -> read(Path.of(args[++index]), withoutServices);
                case "--" -> {
                    arguments.addAll(List.of(args).subList(index + 1, args.length));
                    index = args.length;
                }
                default -> throw new IllegalArgumentException("Unknown argument " + args[index]);
            }
        }
        return new Options(mainClass, classes, properties, withoutServices, List.copyOf(arguments));
    }

    /** Reads a file of {@code name=value} lines into {@code properties}. */
    private static void read(Path file, Map<String, Object> properties) throws IOException {
        for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            int separator = line.indexOf('=');
            if (separator > 0) properties.put(line.substring(0, separator), line.substring(separator + 1));
        }
    }

    /**
     * Starts the application {@code options} name as {@code start} says, and returns what {@code reader} reads of it.
     * The properties are also system properties, which Spring Boot's config data reads before the hook's listener sees
     * the environment, so the helper's JVM runs nothing else.
     *
     * @throws ContextFailure the application's context failed to start
     * @throws Failure there is no main class to run, it runs no application, or the reader failed
     */
    public static <T> T run(Options options, Start start, Reader<T> reader) throws Failure {
        System.setProperty("spring.devtools.restart.enabled", "false");
        Class<?> application = MainClass.find(options);
        Method main;
        try {
            main = application.getMethod("main", String[].class);
        } catch (NoSuchMethodException error) {
            throw new Failure(application.getName() + " has no public static main(String[]) method", error);
        }
        Map<String, Object> properties = new LinkedHashMap<>();
        if (!start.keepsWebType()) properties.put("spring.main.web-application-type", "none");
        properties.put("spring.main.lazy-initialization", "false");
        // A held application is closed by the reader's thread; the hook would wait for that close without end.
        if (start.holds()) properties.put("spring.main.register-shutdown-hook", "false");
        properties.putAll(options.properties());
        properties.forEach((name, value) -> System.setProperty(name, String.valueOf(value)));
        Set<String> untouched = Collections.synchronizedSet(new TreeSet<>());
        return start.holds()
            ? Runs.held(application, main, properties, start, untouched, reader)
            : Runs.abandoned(application, main, properties, start, untouched, reader);
    }

    /** The messages of {@code error} and its causes, each said once. */
    public static String describe(Throwable error) {
        StringBuilder message = new StringBuilder(String.valueOf(error.getMessage()));
        for (Throwable cause = error.getCause(); cause != null && cause != cause.getCause(); cause = cause.getCause()) {
            if (cause.getMessage() != null && !message.toString().contains(cause.getMessage())) message.append(": ").append(cause.getMessage());
        }
        return message.toString();
    }
}
