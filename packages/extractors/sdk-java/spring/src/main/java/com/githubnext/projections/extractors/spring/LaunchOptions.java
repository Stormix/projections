package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.SortedMap;
import java.util.TreeMap;

/**
 * The inputs every Spring extractor that launches the application shares ({@link SpringLaunch}): which project to
 * build, with which build, its main class and the properties and profiles it starts with. An extractor's own inputs are
 * its own options' ({@link SpringDiOptions} for {@code spring-di}). The checks here are the ones {@link Application}
 * makes too, so a value given by hand is checked as its input is.
 *
 * @param project {@code inputs.project}: the application's project directory, relative to the project examined
 * @param build {@code inputs.build}; null detects it from the project
 * @param mainClass {@code inputs.mainClass}, or null to find the one {@code @SpringBootApplication} class with a main
 *     method
 * @param properties {@code inputs.properties}: properties the application starts with, over {@link #WITHOUT_SERVICES},
 *     in order of name
 * @param profiles {@code inputs.profiles}: the profiles it starts with, as {@code spring.profiles.active}; null for none
 *     given
 */
public record LaunchOptions(
        String project, BuildTool build, String mainClass, Map<String, String> properties, List<String> profiles) {
    /**
     * Spring properties every launch starts the application with, in order, so it starts without the services it would
     * otherwise start or connect to. Each is a value Spring binds, not a condition, so the same beans are created;
     * {@code inputs.properties} overrides them.
     */
    public static final Map<String, String> WITHOUT_SERVICES = withoutServices();

    /** The summary of an {@code inputs.project} that isn't the application's project directory. */
    static final String PROJECT =
            "inputs.project isn't a directory in the repository: set it to the Spring Boot application's project directory";
    private static final String PROPERTIES =
            "inputs.properties isn't a map of property names to single-line values: fix the entry the first error names";
    private static final String PROFILES =
            "inputs.profiles isn't a list of profiles: set it to the names of the Spring profiles to activate";
    private static final String MAIN_CLASS =
            "inputs.mainClass isn't a class name: set it to the application's main class, or leave it out to find it";

    /** The property the profiles start the application with. */
    private static final String ACTIVE_PROFILES = "spring.profiles.active";

    /**
     * The options as given, the properties kept by name and both they and the profiles copied.
     *
     * @param project {@code inputs.project}
     * @param build {@code inputs.build}, or null
     * @param mainClass {@code inputs.mainClass}, or null
     * @param properties {@code inputs.properties}; null for none
     * @param profiles {@code inputs.profiles}, or null
     */
    public LaunchOptions {
        Objects.requireNonNull(project, "project");
        SortedMap<String, String> named = new TreeMap<>(Models.CODE_POINTS);
        named.putAll(properties == null ? Map.of() : properties);
        properties = Collections.unmodifiableSortedMap(named);
        profiles = profiles == null ? null : List.copyOf(profiles);
    }

    /**
     * The options of a definition without inputs: the project at the root, its build detected, its main class found.
     *
     * @return the options
     */
    public static LaunchOptions defaults() {
        return new LaunchOptions(".", null, null, Map.of(), null);
    }

    /**
     * The definition's launch inputs, failing on an invalid one: {@code inputs.project}, {@code inputs.build},
     * {@code inputs.properties}, {@code inputs.profiles}, then {@code inputs.mainClass}. Whether the project is in the
     * revision, and the build it has, are {@link Application#read}'s to find.
     *
     * @param request the request
     * @param extractor the extractor's name, which an invalid {@code inputs.build}'s failure names
     * @return the options
     * @throws ExtractorFailedException an input is invalid, saying which and how
     */
    public static LaunchOptions read(Request request, String extractor) {
        return read(request.inputs(), extractor);
    }

    /**
     * {@link #read(Request, String)} for a definition's {@code inputs}.
     *
     * @param inputs the inputs
     * @param extractor the extractor's name, which an invalid {@code inputs.build}'s failure names
     * @return the options
     * @throws ExtractorFailedException an input is invalid, saying which and how
     */
    public static LaunchOptions read(JsonObject inputs, String extractor) {
        String project = project(inputs);
        BuildTool build = build(inputs, extractor);
        SortedMap<String, String> properties = properties(inputs);
        List<String> profiles = profiles(inputs);
        return new LaunchOptions(project, build, mainClass(inputs), properties, profiles);
    }

    /**
     * Every property the application starts with: {@link #WITHOUT_SERVICES}, then {@link #properties} and
     * {@link #profiles} (as {@code spring.profiles.active}) over them.
     *
     * @return the properties, by name
     */
    public SortedMap<String, String> effectiveProperties() {
        SortedMap<String, String> effective = new TreeMap<>(Models.CODE_POINTS);
        effective.putAll(WITHOUT_SERVICES);
        effective.putAll(properties);
        if (profiles != null) {
            effective.put(ACTIVE_PROFILES, String.join(",", profiles));
        }
        return effective;
    }

    /** {@code inputs.project}, or {@code .} when it isn't given. */
    static String project(JsonObject inputs) {
        return checked(PROJECT, () -> InputValues.input(inputs, "project", "."));
    }

    /** {@code inputs.build}, or null when it isn't given; its failure names {@code extractor}. */
    static BuildTool build(JsonObject inputs, String extractor) {
        if (!inputs.containsKey("build")) {
            return null;
        }
        return checked(
                "inputs.build isn't a build " + extractor + " runs: set it to gradle or maven",
                () -> buildTool(InputValues.input(inputs, "build", null)));
    }

    /** {@code inputs.properties}, by name; none when it isn't given. */
    static SortedMap<String, String> properties(JsonObject inputs) {
        SortedMap<String, String> properties = new TreeMap<>(Models.CODE_POINTS);
        if (inputs.containsKey("properties")) {
            checked(PROPERTIES, () -> readProperties(inputs.get("properties"), properties));
        }
        return properties;
    }

    /** {@code inputs.profiles}, or null when it isn't given. */
    static List<String> profiles(JsonObject inputs) {
        return inputs.containsKey("profiles")
                ? checked(PROFILES, () -> InputValues.strings(inputs.get("profiles"), "inputs.profiles"))
                : null;
    }

    /** {@code inputs.mainClass}, or null when it isn't given. */
    static String mainClass(JsonObject inputs) {
        return inputs.containsKey("mainClass")
                ? checked(MAIN_CLASS, () -> InputValues.input(inputs, "mainClass", null))
                : null;
    }

    /** Each of {@link #WITHOUT_SERVICES} that {@code properties} (the effective properties) override, as {@code name=value}. */
    static List<String> overridden(Map<String, String> properties) {
        List<String> overridden = new ArrayList<>();
        for (Map.Entry<String, String> without : WITHOUT_SERVICES.entrySet()) {
            String effective = properties.get(without.getKey());
            if (effective != null && !effective.equals(without.getValue())) {
                overridden.add(without.getKey() + "=" + effective);
            }
        }
        return overridden;
    }

    /** That {@code properties} and {@code profiles} are what {@code inputs.properties} and {@code inputs.profiles} must be. */
    static void checkProperties(Map<String, String> properties, List<String> profiles) {
        SortedMap<String, String> named = new TreeMap<>(Models.CODE_POINTS);
        named.putAll(properties);
        for (Map.Entry<String, String> property : named.entrySet()) {
            checked(PROPERTIES, () -> checkProperty(property.getKey(), property.getValue()));
        }
        for (String profile : profiles == null ? List.<String>of() : profiles) {
            checked(PROFILES, () -> InputValues.text(JsonString.of(profile), "inputs.profiles"));
        }
    }

    /** {@code text}, checked as {@code inputs.project} is. */
    static String projectPath(String text) {
        return checked(PROJECT, () -> InputValues.text(JsonString.of(text), "inputs.project"));
    }

    /** {@code text}, checked as {@code inputs.mainClass} is. */
    static String mainClassName(String text) {
        return checked(MAIN_CLASS, () -> InputValues.text(JsonString.of(text), "inputs.mainClass"));
    }

    /** What {@code read} answers, or the failure for {@code summary} whose first error is why it couldn't. */
    static <T> T checked(String summary, Read<T> read) {
        try {
            return read.read();
        } catch (IllegalArgumentException invalid) {
            throw Extractor.fail(summary, Diagnostic.of(invalid.getMessage()));
        }
    }

    /** A read of an input value that fails with an {@link IllegalArgumentException} saying what it must be. */
    @FunctionalInterface
    interface Read<T> {
        T read();
    }

    private static BuildTool buildTool(String name) {
        for (BuildTool build : BuildTool.values()) {
            if (build.value().equals(name)) {
                return build;
            }
        }
        throw new IllegalArgumentException("inputs.build must be gradle or maven, not " + name);
    }

    /** Each of {@code inputs.properties} ({@code value}) into {@code properties}, by name. */
    private static Void readProperties(JsonValue value, Map<String, String> properties) {
        SortedMap<String, JsonValue> named = new TreeMap<>(Models.CODE_POINTS);
        named.putAll(InputValues.object(value, "inputs.properties"));
        for (Map.Entry<String, JsonValue> property : named.entrySet()) {
            if (!(property.getValue() instanceof JsonString text)) {
                throw new IllegalArgumentException("inputs.properties." + property.getKey() + " must be a string");
            }
            checkProperty(property.getKey(), text.value());
            properties.put(property.getKey(), text.value());
        }
        return null;
    }

    /**
     * That the property {@code name} set to {@code value} maps a property name to a single-line value: neither holds a
     * line terminator the helper's {@code Files.readAllLines} splits on ({@code \n} or {@code \r}), which would let a
     * value add a property of its own.
     */
    private static Void checkProperty(String name, String value) {
        if (name.isEmpty() || name.indexOf('=') >= 0 || breaksLine(name) || breaksLine(value)) {
            throw new IllegalArgumentException("inputs.properties must map property names to single-line values");
        }
        return null;
    }

    /** Whether {@code text} holds a line terminator {@code Files.readAllLines} splits on. */
    private static boolean breaksLine(String text) {
        return text.indexOf('\n') >= 0 || text.indexOf('\r') >= 0;
    }

    private static Map<String, String> withoutServices() {
        Map<String, String> without = new LinkedHashMap<>();
        // Spring Boot's Docker Compose support would start the compose file's services.
        without.put("spring.docker.compose.enabled", "false");
        // Hibernate creates, updates or drops no tables.
        without.put("spring.jpa.properties.hibernate.hbm2ddl.auto", "none");
        without.put("spring.jpa.properties.jakarta.persistence.schema-generation.database.action", "none");
        // Kafka creates no topics, and no message listener, stream or scheduler starts.
        without.put("spring.kafka.admin.auto-create", "false");
        without.put("spring.kafka.listener.auto-startup", "false");
        without.put("spring.kafka.streams.auto-startup", "false");
        without.put("spring.rabbitmq.listener.simple.auto-startup", "false");
        without.put("spring.rabbitmq.listener.direct.auto-startup", "false");
        without.put("spring.rabbitmq.listener.stream.auto-startup", "false");
        without.put("spring.jms.listener.auto-startup", "false");
        without.put("spring.quartz.auto-startup", "false");
        return Collections.unmodifiableMap(without);
    }
}
