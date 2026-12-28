package projections.spring;

import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import javax.sql.DataSource;
import org.springframework.beans.factory.BeanFactoryUtils;
import org.springframework.beans.factory.config.BeanDefinition;
import projections.spring.launch.Launch;
import projections.spring.launch.Start;

/**
 * `spring-di`: the application's Spring Boot context, built by its own main method
 * and its own Spring, read from the bean factory.
 *
 * <p>The main method runs under the shared launch ({@link Launch#run}) with spring-di's
 * start: the application is non-web and eager, its bean factory records every dependency
 * it resolves, and the run is abandoned once the context is refreshed, so no web server
 * starts and no runner is called. It writes the bean model ({@link Composition#model}),
 * which the extractor's stages draw.
 */
public final class Extractor {
    /** spring-di's start: the launch's defaults, with the bean factory that records dependency resolution. */
    private static final Start START = Start.defaults()
        .beanFactory(RecordingBeanFactory::new, "spring-di needs its own to record dependency resolution");

    private Extractor() {}

    public static void main(String[] args) throws Exception {
        Launch.main(args, Extractor::extract);
    }

    static String extract(Launch.Options options) throws Launch.Failure {
        try {
            return Launch.run(options, START, launched ->
                Json.write(new Composition((RecordingBeanFactory) launched.factory(), launched.application()).model()));
        } catch (Launch.ContextFailure failed) {
            Class<?> application = failed.application();
            Throwable cause = failed.getCause();
            String missing = MissingService.limitation(application.getName(), cause);
            if (missing == null) {
                missing = MissingSchema.limitation(application.getName(), cause, database((RecordingBeanFactory) failed.factory(), application, options));
            }
            if (missing != null) throw new Launch.Failure(missing + " Spring's failure: " + Launch.describe(cause), cause);
            throw failed;
        }
    }

    /**
     * The database {@code application} started with, as {@code factory} built it, for {@link MissingSchema}: null when
     * the factory wasn't created, or reading it fails in any way ({@link MissingSchema#bestEffort}), so that the
     * application's own failure is reported.
     */
    private static MissingSchema.Database database(RecordingBeanFactory factory, Class<?> application, Launch.Options options) {
        if (factory == null) return null;
        return MissingSchema.bestEffort(() -> {
            String[] dataSources = factory.getBeanNamesForType(DataSource.class, true, false);
            List<String> urls = Arrays.stream(dataSources).map(factory.dataSourceUrls::get).toList();
            boolean bootDataSources = dataSources.length > 0
                && Arrays.stream(dataSources).allMatch(name -> definedBySpringBoot(factory, name));
            // Off while the property keeps the value spring-di's defaults give it.
            String action = Constants.SCHEMA_GENERATION_ACTION;
            boolean generationOff = options.withoutServices().containsKey(action)
                && Objects.equals(options.properties().get(action), options.withoutServices().get(action));
            return new MissingSchema.Database(urls, bootDataSources, jpa(factory, application).generatesSchema(), generationOff);
        });
    }

    /**
     * {@code factory}'s JPA, for {@link MissingSchema.Jpa}: none when spring-orm isn't on the classpath. An application
     * that excludes Spring Boot's JPA auto-configuration has no entity manager factory, whatever its classpath holds.
     */
    private static MissingSchema.Jpa jpa(RecordingBeanFactory factory, Class<?> application) {
        ClassLoader loader = application.getClassLoader();
        Class<?> type = load(Constants.ENTITY_MANAGER_FACTORY_BEAN, loader);
        if (type == null) return new MissingSchema.Jpa(0, false, false, false);
        String[] factories = factory.getBeanNamesForType(type, true, false);
        boolean bootDefined = Arrays.stream(factories).allMatch(name -> definedBySpringBoot(factory, name));
        // A FactoryBean's names by type carry the & prefix; it was recorded by its bean name.
        boolean bootstrapped = Arrays.stream(factories)
            .allMatch(name -> factory.bootstrapped.contains(BeanFactoryUtils.transformedBeanName(name)));
        boolean customized = Constants.HIBERNATE_PROPERTIES_CUSTOMIZERS.stream()
            .map(name -> load(name, loader))
            .filter(Objects::nonNull)
            .flatMap(customizer -> Arrays.stream(factory.getBeanNamesForType(customizer, true, false)))
            .anyMatch(name -> !definedBySpringBoot(factory, name));
        return new MissingSchema.Jpa(factories.length, bootDefined, bootstrapped, customized);
    }

    /** The class {@code name} from {@code loader}, or null when the application doesn't have it. */
    private static Class<?> load(String name, ClassLoader loader) {
        try {
            return Class.forName(name, false, loader);
        } catch (ClassNotFoundException absent) {
            return null;
        }
    }

    /** Whether the bean {@code name} is defined by Spring Boot's own classes: its auto-configuration's, say. */
    private static boolean definedBySpringBoot(RecordingBeanFactory factory, String name) {
        BeanDefinition definition = factory.getMergedBeanDefinition(name);
        String defining = definition.getBeanClassName();
        if (definition.getFactoryBeanName() != null) {
            Class<?> owner = factory.getType(definition.getFactoryBeanName(), false);
            defining = owner == null ? null : owner.getName();
        }
        return defining != null && defining.startsWith(Constants.SPRING_BOOT_PACKAGE);
    }
}
