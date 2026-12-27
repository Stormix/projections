package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.StageFailedException;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.function.Function;

/**
 * The {@code spring-di} built-in, built from public parts: the beans of a Spring Boot application and the dependencies
 * its own bean factory resolves, as the {@code dependency-injection/v0} vocabulary on {@code architecture/v0}.
 *
 * <p>The built-in is {@link #defaults(SpringDiOptions)}, a composition of named stages over a {@link Container}, each
 * made by its factory, the definition's inputs read once into {@link SpringDiOptions}: {@link #STAGE_SELECT}
 * ({@link #select}) keeps the application's beans and the beans they inject, {@link #STAGE_REGISTRATIONS}
 * ({@link #registrations}) draws each one's service, registration and implementation, {@link #STAGE_DEPENDENCIES}
 * ({@link #dependencies}) its dependencies and {@link #STAGE_METADATA} ({@link #metadata}) the metadata. A team's
 * convention is a stage of its own that reads the same facts: a custom stereotype annotation, or a company's
 * {@code @Bean} factory annotation.
 *
 * <pre>{@code
 * Stage<Container> contexts = new Stage<>("contexts", container -> {
 *     for (Bean bean : container.model().beans()) {
 *         Annotation useCase = bean.annotation("com.example.UseCase");
 *         Entity registration = container.entities().get(BeanItems.registrationId(bean.name()));
 *         if (useCase != null && useCase.text("context") != null && registration != null) {
 *             registration.data().put("module", JsonString.of(useCase.text("context")));
 *         }
 *     }
 * });
 * SpringDi.run(options -> SpringDi.defaults(options).after(SpringDi.STAGE_REGISTRATIONS, contexts));
 * }</pre>
 */
public final class SpringDi {
    /** The built-in's name. */
    public static final String EXTRACTOR = "spring-di";

    /** The schema every extraction has. */
    public static final String SCHEMA = "architecture/v0";

    /** The vocabulary every extraction declares, defined in {@code docs/models/dependency-injection-model.md}. */
    public static final String VOCABULARY = "dependency-injection/v0";

    /**
     * Keeps the beans the extraction draws ({@link #select}): the application's (or every bean, with
     * {@code inputs.include: all}), plus the beans they inject.
     */
    public static final String STAGE_SELECT = "spring-di/select";

    /** Draws each kept bean's service, registration and implementation ({@link #registrations}). */
    public static final String STAGE_REGISTRATIONS = "spring-di/registrations";

    /** Draws each kept bean's dependencies on the kept beans Spring chose ({@link #dependencies}). */
    public static final String STAGE_DEPENDENCIES = "spring-di/dependencies";

    /** Writes the metadata and limitations ({@link #metadata}). */
    public static final String STAGE_METADATA = "spring-di/metadata";

    private SpringDi() {}

    /**
     * The select stage ({@link #STAGE_SELECT}): the beans {@code include} keeps, plus the beans they inject.
     *
     * @param include which beans to keep ({@link SpringDiOptions#include})
     * @return the stage
     */
    public static Stage<Container> select(Include include) {
        return new Stage<>(STAGE_SELECT, container -> container.select(include));
    }

    /**
     * The registrations stage ({@link #STAGE_REGISTRATIONS}): each kept bean's service, registration and
     * implementation, drawn with {@link Container#register}.
     *
     * @return the stage
     */
    public static Stage<Container> registrations() {
        return new Stage<>(STAGE_REGISTRATIONS, Container::registrations);
    }

    /**
     * The dependencies stage ({@link #STAGE_DEPENDENCIES}): each kept bean's dependencies on the kept beans Spring
     * chose ({@link BeanItems#dependsOn}).
     *
     * @return the stage
     */
    public static Stage<Container> dependencies() {
        return new Stage<>(STAGE_DEPENDENCIES, Container::dependencies);
    }

    /**
     * The metadata stage ({@link #STAGE_METADATA}): Spring's versions, the main class, which beans {@code include}
     * keeps, the application's packages and the limitations, with what the effective {@code properties} override. It
     * checks the properties as {@code inputs.properties} is checked.
     *
     * @param include which beans are kept ({@link SpringDiOptions#include})
     * @param properties every property the application starts with ({@link SpringDiOptions#effectiveProperties})
     * @return the stage
     */
    public static Stage<Container> metadata(Include include, Map<String, String> properties) {
        SortedMap<String, String> given = new TreeMap<>(Models.CODE_POINTS);
        given.putAll(properties);
        return new Stage<>(STAGE_METADATA, container -> {
            SpringDiOptions.checkProperties(given, null);
            container.describe(include, given);
        });
    }

    /**
     * The {@code spring-di} built-in: its stages, in order, the select and metadata stages given their parts of
     * {@code options}.
     *
     * @param options the definition's inputs
     * @return the composition
     */
    public static Pipeline<Container> defaults(SpringDiOptions options) {
        return new Pipeline<>(List.of(
                select(options.include()),
                registrations(),
                dependencies(),
                metadata(options.include(), options.effectiveProperties())));
    }

    /**
     * The built-in for a definition without inputs ({@link SpringDiOptions#defaults()}).
     *
     * @return the composition
     */
    public static Pipeline<Container> defaults() {
        return defaults(SpringDiOptions.defaults());
    }

    /**
     * The extraction {@code pipeline} draws of {@code model}, without running anything: a model a source read, a pinned
     * one, or one a test writes. Each item needs an ID and a kind. The stages work on a copy of {@code model}, as the
     * Rust built-in's take it by value, so a stage that reorders or removes beans never changes it: the built-in and a
     * team's conventions can each be composed over one model.
     *
     * @param model the bean model
     * @param pipeline the composition
     * @return the extraction, its items in order of ID
     * @throws StageFailedException a stage failed; its exception is the cause
     * @throws IllegalArgumentException an item has no ID or kind, or data that isn't an object
     */
    public static Extraction compose(BeanModel model, Pipeline<Container> pipeline) {
        Container container = new Container(BeanModel.of(model.json().deepCopy()));
        pipeline.run(container);
        return Snapshots.exported(container.extraction().json());
    }

    /**
     * The bean model of {@code application} ({@link Application#read}): its Gradle or Maven build reports its runtime
     * classpath, and the helper, compiled against it with the repository's JDK ({@code JAVA_HOME}, else {@code javac}
     * and {@code java} on PATH), runs its main method without a web server and writes the beans its own bean factory
     * composed. Running it is running repository code, so the run must be trusted; the application is checked
     * ({@link Application#check}) before anything runs.
     *
     * @param request the request
     * @param application the application
     * @return the bean model
     * @throws ExtractorFailedException the run isn't trusted, or the build, the helper's compilation or the application
     *     failed, saying why in spring-di's words
     * @throws IOException the scratch directory the build and the helper write can't be written
     */
    public static BeanModel analyze(Request request, Application application) throws IOException {
        return Helper.analyze(request, application);
    }

    /**
     * The extraction {@code compose(options)} draws of the application the definition {@code request} runs selects,
     * the bean model read by running it ({@link BeanModelSource#LIVE}): the built-in is
     * {@code SpringDi.extract(request, SpringDi::defaults)}.
     *
     * @param request the request
     * @param compose the composition for the options: {@code SpringDi::defaults}, or the defaults with stages of a
     *     team's own
     * @return the extraction, which the entry point finishes and writes
     * @throws Exception the run isn't trusted, an input is invalid, the application couldn't be built or run, or a
     *     stage failed
     */
    public static Extraction extract(Request request, Function<SpringDiOptions, Pipeline<Container>> compose)
            throws Exception {
        return extract(request, compose, BeanModelSource.LIVE);
    }

    /**
     * Runs {@code compose(options)} as an extractor process, reading the request on stdin and writing the extraction on
     * stdout ({@link Extractor#run}): the built-in is {@code SpringDi.run(SpringDi::defaults)}, and an extension's
     * the defaults with stages of its own.
     *
     * @param compose the composition for the options
     */
    public static void run(Function<SpringDiOptions, Pipeline<Container>> compose) {
        Extractor.run(request -> extract(request, compose));
    }

    /**
     * The extraction {@code compose(options)} draws of the application the definition {@code request} runs selects,
     * declaring {@link #VOCABULARY}: the run's trust checked first when the definition runs the application (it has no
     * snapshot), then the inputs read into {@link SpringDiOptions}, then the bean model read with {@code source}. A
     * pre-exported snapshot ({@link SpringDiOptions#snapshot}) is the extraction as it is, without the stages or the
     * source; a revision without the declared snapshot, or without the project the source looks for, has no beans.
     *
     * @param request the request
     * @param compose the composition for the options: {@code SpringDi::defaults}, or the defaults with stages of a
     *     team's own
     * @param source where the bean model comes from, when there is no snapshot
     * @return the extraction, which the entry point finishes and writes
     * @throws Exception the run isn't trusted, an input is invalid, the model couldn't be read or a stage failed
     */
    public static Extraction extract(
            Request request, Function<SpringDiOptions, Pipeline<Container>> compose, BeanModelSource source)
            throws Exception {
        // The main method, the build and every bean's construction are repository code.
        SpringDiOptions.requireTrust(request);
        SpringDiOptions options = SpringDiOptions.read(request);
        Pipeline<Container> pipeline = compose.apply(options);
        Extraction extraction = extraction(request, options, pipeline, source);
        extraction.vocabularies(List.of(VOCABULARY));
        return extraction;
    }

    private static Extraction extraction(
            Request request, SpringDiOptions options, Pipeline<Container> pipeline, BeanModelSource source)
            throws Exception {
        if (options.snapshot() != null) {
            return Snapshots.read(request, options.snapshot());
        }
        BeanModel model = source.read(request, options);
        if (model == null) {
            return Snapshots.absent();
        }
        return compose(model, pipeline);
    }
}
