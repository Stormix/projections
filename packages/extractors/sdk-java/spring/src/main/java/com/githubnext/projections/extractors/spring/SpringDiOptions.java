package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.SortedMap;

/**
 * The definition's inputs, read once ({@link #read(Request)}): spring-di's own (a snapshot, which beans to keep) and
 * the launch's, which every Spring extractor that runs the application shares ({@link LaunchOptions}: which project to
 * build, with which build, and the properties the application starts with). The only class that reads the inputs, so
 * nothing reads them while a composition runs; the checks here are the ones the stages make too, so a value given by
 * hand is checked as its input is. With a snapshot, the others aren't read.
 *
 * @param snapshot {@code inputs.snapshot}: a pre-exported extraction, read in place of running the application; null
 *     runs it
 * @param include {@code inputs.include}: which beans the extraction keeps
 * @param launch the launch's inputs: {@code inputs.project}, {@code build}, {@code mainClass}, {@code properties} and
 *     {@code profiles}
 */
public record SpringDiOptions(String snapshot, Include include, LaunchOptions launch) {
    /** The summary of an {@code inputs.snapshot} that isn't a file. */
    static final String SNAPSHOT =
            "inputs.snapshot isn't a file: set it to the bean snapshot's path, relative to the project";
    private static final String INCLUDE = "inputs.include isn't a selection of beans: set it to application or all";

    /**
     * The options as given.
     *
     * @param snapshot {@code inputs.snapshot}, or null
     * @param include {@code inputs.include}
     * @param launch the launch's inputs
     */
    public SpringDiOptions {
        Objects.requireNonNull(include, "include");
        Objects.requireNonNull(launch, "launch");
    }

    /**
     * The options of a definition without inputs: the application's beans kept, and the launch's defaults
     * ({@link LaunchOptions#defaults()}).
     *
     * @return the options
     */
    public static SpringDiOptions defaults() {
        return new SpringDiOptions(null, Include.APPLICATION, LaunchOptions.defaults());
    }

    /**
     * The definition's inputs, failing as the built-in does on an invalid one: {@code inputs.snapshot} alone when it's
     * given, else {@code inputs.project}, {@code inputs.build}, {@code inputs.include}, {@code inputs.properties},
     * {@code inputs.profiles}, then {@code inputs.mainClass}. Whether the project is in the revision, and the build it
     * has, are the {@link BeanModelSource}'s to find.
     *
     * @param request the request
     * @return the options
     * @throws ExtractorFailedException an input is invalid, saying which and how
     */
    public static SpringDiOptions read(Request request) {
        return read(request.inputs());
    }

    /**
     * {@link #read(Request)} for a definition's {@code inputs}.
     *
     * @param inputs the inputs
     * @return the options
     * @throws ExtractorFailedException an input is invalid, saying which and how
     */
    public static SpringDiOptions read(JsonObject inputs) {
        if (inputs.containsKey("snapshot")) {
            String snapshot = LaunchOptions.checked(SNAPSHOT, () -> InputValues.input(inputs, "snapshot", null));
            return new SpringDiOptions(snapshot, Include.APPLICATION, LaunchOptions.defaults());
        }
        String project = LaunchOptions.project(inputs);
        BuildTool build = LaunchOptions.build(inputs, SpringDi.EXTRACTOR);
        Include include = LaunchOptions.checked(
                INCLUDE, () -> include(InputValues.input(inputs, "include", Include.APPLICATION.value())));
        SortedMap<String, String> properties = LaunchOptions.properties(inputs);
        List<String> profiles = LaunchOptions.profiles(inputs);
        String mainClass = LaunchOptions.mainClass(inputs);
        return new SpringDiOptions(null, include, new LaunchOptions(project, build, mainClass, properties, profiles));
    }

    /**
     * {@code inputs.project}: the application's project directory, relative to the project examined.
     *
     * @return the launch's {@link LaunchOptions#project}
     */
    public String project() {
        return launch.project();
    }

    /**
     * {@code inputs.build}; null detects it from the project.
     *
     * @return the launch's {@link LaunchOptions#build}
     */
    public BuildTool build() {
        return launch.build();
    }

    /**
     * {@code inputs.mainClass}, or null to find the one {@code @SpringBootApplication} class with a main method.
     *
     * @return the launch's {@link LaunchOptions#mainClass}
     */
    public String mainClass() {
        return launch.mainClass();
    }

    /**
     * {@code inputs.properties}, in order of name.
     *
     * @return the launch's {@link LaunchOptions#properties}
     */
    public Map<String, String> properties() {
        return launch.properties();
    }

    /**
     * {@code inputs.profiles}; null for none given.
     *
     * @return the launch's {@link LaunchOptions#profiles}
     */
    public List<String> profiles() {
        return launch.profiles();
    }

    /**
     * Every property the application starts with ({@link LaunchOptions#effectiveProperties}).
     *
     * @return the properties, by name
     */
    public SortedMap<String, String> effectiveProperties() {
        return launch.effectiveProperties();
    }

    /**
     * That the run {@code request} examines is trusted when its definition runs the application (has no snapshot):
     * checked before the inputs are read, as the application's run checks it before it reads them.
     */
    static void requireTrust(Request request) {
        if (!request.inputs().containsKey("snapshot")) {
            request.requireTrust();
        }
    }

    /** {@code text}, checked as {@code inputs.snapshot} is. */
    static String snapshotPath(String text) {
        return LaunchOptions.checked(SNAPSHOT, () -> InputValues.text(JsonString.of(text), "inputs.snapshot"));
    }

    private static Include include(String name) {
        for (Include include : Include.values()) {
            if (include.value().equals(name)) {
                return include;
            }
        }
        throw new IllegalArgumentException("inputs.include must be application or all");
    }
}
