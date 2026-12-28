package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import java.util.List;

/**
 * A second Spring extractor, {@code spring-check}, which {@link LaunchTest} runs: through this library's shared launch
 * alone, with a helper of its own ({@code check/projections/check/Check.java} among the test resources), it draws one
 * entity whose data is what the helper wrote of how the application started.
 */
public final class LaunchCheckExtractor {
    /** The extractor's name. */
    static final String EXTRACTOR = "spring-check";

    /** Its helper, which isn't a bean model. */
    static final LaunchHelper HELPER = new LaunchHelper(
            EXTRACTOR, LaunchCheckExtractor.class, "check/", List.of("projections/check/Check.java"), "projections.check.Check");

    private LaunchCheckExtractor() {}

    /**
     * Runs the extractor: the request on stdin, the extraction on stdout. {@code inputs.mode} is the helper's argument.
     *
     * @param arguments none
     */
    public static void main(String[] arguments) {
        Extractor.run(request -> {
            LaunchOptions options = LaunchOptions.read(request, EXTRACTOR);
            Application application = Application.read(request, options);
            String mode = request.inputs().string("mode");
            String written = SpringLaunch.run(request, application, HELPER.withArguments(List.of(mode)));
            JsonObject data = new JsonObject();
            written.lines().forEach(line -> {
                int separator = line.indexOf('=');
                data.put(line.substring(0, separator), JsonString.of(line.substring(separator + 1)));
            });
            return new Extraction()
                    .schema(SpringDi.SCHEMA)
                    .entities(List.of(new Entity().id("launch:" + mode).kind("launch").label(mode).data(data)));
        });
    }
}
