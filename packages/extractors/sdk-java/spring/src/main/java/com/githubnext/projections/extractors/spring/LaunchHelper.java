package com.githubnext.projections.extractors.spring;

import java.util.List;
import java.util.Objects;

/**
 * A Spring extractor's helper, which {@link SpringLaunch#run} compiles and runs: first-party Java source that imports
 * only the JDK, Spring and the launch's own sources ({@code projections.spring.launch}), shipped as the extractor's
 * resources beside {@code owner}. Its main class hands the launch's arguments to {@code Launch.main}, starts the
 * application with {@code Launch.run}, and writes its result on stdout.
 *
 * @param extractor the extractor's name, which its failures name ({@code spring-di})
 * @param owner the class beside whose resources the sources are, whose class loader reads them
 * @param resources the sources' directory, relative to {@code owner}'s package, ending with {@code /}
 * @param sources each source's path below {@code resources}, as its package and class name it ({@code
 *     projections/routes/Reader.java}), never in the launch's own package
 * @param mainClass the class whose main method runs the helper
 * @param arguments the helper's own arguments, after the launch's and {@code --}; none for none
 */
public record LaunchHelper(
        String extractor, Class<?> owner, String resources, List<String> sources, String mainClass, List<String> arguments) {
    /**
     * The helper as given, checked: its sources Java files below {@code resources}, outside the launch's package.
     *
     * @param extractor the extractor's name
     * @param owner the class beside whose resources the sources are
     * @param resources the sources' directory
     * @param sources the sources' paths below {@code resources}
     * @param mainClass the helper's main class
     * @param arguments the helper's own arguments; null for none
     * @throws IllegalArgumentException a value isn't what it must be
     */
    public LaunchHelper {
        Objects.requireNonNull(owner, "owner");
        if (extractor == null || extractor.isBlank()) {
            throw new IllegalArgumentException("A helper names its extractor");
        } else if (resources == null || !(resources.isEmpty() || resources.endsWith("/"))) {
            throw new IllegalArgumentException("A helper's resources are a directory ending with /");
        } else if (mainClass == null || mainClass.isBlank()) {
            throw new IllegalArgumentException("A helper names its main class");
        } else if (sources == null || sources.isEmpty()) {
            throw new IllegalArgumentException("A helper has sources");
        }
        sources = List.copyOf(sources);
        for (String source : sources) {
            if (!source.endsWith(".java") || source.startsWith("/") || source.contains("\\")
                    || List.of(source.split("/")).contains("..")) {
                throw new IllegalArgumentException("A helper's source is a Java file below its resources: " + source);
            } else if (source.startsWith(SpringLaunch.PACKAGE)) {
                throw new IllegalArgumentException("A helper's source can't be in the launch's package: " + source);
            }
        }
        arguments = arguments == null ? List.of() : List.copyOf(arguments);
    }

    /**
     * A helper without arguments of its own.
     *
     * @param extractor the extractor's name
     * @param owner the class beside whose resources the sources are
     * @param resources the sources' directory
     * @param sources the sources' paths below {@code resources}
     * @param mainClass the helper's main class
     */
    public LaunchHelper(String extractor, Class<?> owner, String resources, List<String> sources, String mainClass) {
        this(extractor, owner, resources, sources, mainClass, List.of());
    }

    /**
     * This helper, given its own {@code arguments}: the extractor's options it reads, say.
     *
     * @param arguments the arguments
     * @return the helper
     */
    public LaunchHelper withArguments(List<String> arguments) {
        return new LaunchHelper(extractor, owner, resources, sources, mainClass, arguments);
    }
}
