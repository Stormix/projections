package projections.spring.launch;

import java.util.Set;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.beans.factory.support.MergedBeanDefinitionPostProcessor;
import org.springframework.beans.factory.support.RootBeanDefinition;

/**
 * The beans that change a database when they are initialized: Flyway's migrations, Liquibase's changelogs and Spring
 * Boot's SQL scripts. A launch creates them with their dependencies as usual, but doesn't initialize them, so it
 * neither needs the database nor changes it: {@link LaunchBeanFactory} skips their initialization, and when the
 * application keeps Spring's own bean factory ({@link Start#keepingWebType}), {@link #untouched} tells Spring it was
 * done already.
 */
public final class Databases {
    /** The classes such a bean is, or extends. */
    public static final Set<String> INITIALIZERS = Set.of(
        "org.springframework.boot.sql.init.AbstractScriptDatabaseInitializer",
        "org.springframework.boot.autoconfigure.flyway.FlywayMigrationInitializer",
        "org.springframework.boot.flyway.autoconfigure.FlywayMigrationInitializer",
        "liquibase.integration.spring.SpringLiquibase");

    private Databases() {}

    /** Whether a bean of {@code type} changes a database when it is initialized: it is, or extends, an initializer. */
    public static boolean initializes(Class<?> type) {
        for (Class<?> current = type; current != null; current = current.getSuperclass()) {
            if (INITIALIZERS.contains(current.getName())) return true;
        }
        return false;
    }

    /**
     * A post-processor for Spring's own bean factory that marks each such bean's {@code afterPropertiesSet} as managed
     * elsewhere, so Spring creates the bean but doesn't run it, and adds its name to {@code uninitialized}.
     */
    public static BeanPostProcessor untouched(Set<String> uninitialized) {
        return new Untouched(uninitialized);
    }

    private record Untouched(Set<String> uninitialized) implements MergedBeanDefinitionPostProcessor {
        @Override
        public void postProcessMergedBeanDefinition(RootBeanDefinition definition, Class<?> type, String name) {
            if (initializes(type)) {
                definition.registerExternallyManagedInitMethod("afterPropertiesSet");
                uninitialized.add(name);
            }
        }
    }
}
