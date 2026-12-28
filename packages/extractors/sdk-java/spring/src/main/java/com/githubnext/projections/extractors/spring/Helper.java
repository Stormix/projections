package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonValue;
import java.io.IOException;
import java.util.List;

/**
 * spring-di's helper: first-party Java source, shipped in this library as resources and run with the shared launch
 * ({@link SpringLaunch}). It runs the application's main method with spring-di's start, whose bean factory records each
 * dependency it resolves, and writes the bean model that factory composed.
 */
final class Helper {
    /** The helper's sources, relative to its directory, {@link #RESOURCES}. */
    static final List<String> SOURCES = List.of(
            "projections/spring/Extractor.java",
            "projections/spring/Constants.java",
            "projections/spring/MissingService.java",
            "projections/spring/MissingSchema.java",
            "projections/spring/DataSourceUrls.java",
            "projections/spring/Composition.java",
            "projections/spring/BootReports.java",
            "projections/spring/ClasspathNames.java",
            "projections/spring/Registration.java",
            "projections/spring/DefinitionFacts.java",
            "projections/spring/Annotations.java",
            "projections/spring/Injections.java",
            "projections/spring/InjectionPoints.java",
            "projections/spring/DependencyPoints.java",
            "projections/spring/BeanTypes.java",
            "projections/spring/RecordingBeanFactory.java",
            "projections/spring/Json.java");

    /** Where the helper's sources are among this library's resources, relative to its package. */
    static final String RESOURCES = "helper/";

    /** spring-di's helper, as the shared launch runs it. */
    static final LaunchHelper SPRING_DI =
            new LaunchHelper(SpringDi.EXTRACTOR, Helper.class, RESOURCES, SOURCES, "projections.spring.Extractor");

    private Helper() {}

    /** The bean model of {@code application}, as {@link SpringDi#analyze} reads it. */
    static BeanModel analyze(Request request, Application application) throws IOException {
        return model(SpringLaunch.run(request, application, SPRING_DI));
    }

    /** The bean model the helper wrote, {@code state}, checked against this library's. */
    private static BeanModel model(String state) {
        JsonValue model;
        try {
            model = Json.parse(state);
        } catch (IllegalArgumentException invalid) {
            throw new IllegalStateException("The Spring helper did not produce valid JSON", invalid);
        }
        try {
            return ModelCheck.checked(model);
        } catch (IllegalArgumentException mismatched) {
            throw new IllegalStateException("The Spring helper's bean model doesn't match this library's", mismatched);
        }
    }
}
