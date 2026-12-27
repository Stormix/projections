package projections.spring;

import java.lang.reflect.Constructor;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.Set;
import java.util.TreeSet;
import javax.sql.DataSource;
import org.springframework.beans.BeansException;
import org.springframework.beans.TypeConverter;
import org.springframework.beans.factory.config.DependencyDescriptor;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.beans.factory.support.RootBeanDefinition;

/**
 * The application's own bean factory, recording each dependency it resolves: the
 * requesting bean, the injection point and the bean names Spring chose. Resolution
 * itself is unchanged.
 *
 * <p>Beans that change a database when they are initialized (Flyway migrations,
 * Liquibase changelogs and Spring Boot's SQL scripts) are created with their
 * dependencies as usual, but their initialization does not run, so extraction
 * neither needs the database nor changes it.
 */
final class RecordingBeanFactory extends DefaultListableBeanFactory {
    record Injection(String bean, DependencyDescriptor descriptor, Set<String> names) {}

    /** Initializers whose initialization changes a database, by the class they are or extend. */
    static final Set<String> DATABASE_INITIALIZERS = Set.of(
        "org.springframework.boot.sql.init.AbstractScriptDatabaseInitializer",
        "org.springframework.boot.autoconfigure.flyway.FlywayMigrationInitializer",
        "org.springframework.boot.flyway.autoconfigure.FlywayMigrationInitializer",
        "liquibase.integration.spring.SpringLiquibase");

    final List<Injection> injections = Collections.synchronizedList(new ArrayList<>());

    /** The beans whose database initialization did not run. */
    final Set<String> uninitialized = Collections.synchronizedSet(new TreeSet<>());

    /**
     * Each {@code DataSource} bean's JDBC URL as its properties were bound ({@link DataSourceUrls}), for
     * {@link MissingSchema}: a failed context destroys its beans, so they can't be read after it.
     */
    final Map<String, String> dataSourceUrls = new ConcurrentHashMap<>();

    /** The entity manager factories that finished starting: Hibernate has generated the schema, if it was asked to. */
    final Set<String> bootstrapped = Collections.synchronizedSet(new TreeSet<>());

    @Override
    protected void invokeInitMethods(String beanName, Object bean, RootBeanDefinition mbd) throws Throwable {
        if (bean instanceof DataSource) {
            String url = DataSourceUrls.of(bean);
            if (url != null) dataSourceUrls.put(beanName, url);
        }
        if (initializesDatabase(bean.getClass())) {
            uninitialized.add(beanName);
            return;
        }
        super.invokeInitMethods(beanName, bean, mbd);
        if (is(bean.getClass(), Set.of(Constants.ENTITY_MANAGER_FACTORY_BEAN))) bootstrapped.add(beanName);
    }

    static boolean initializesDatabase(Class<?> type) {
        return is(type, DATABASE_INITIALIZERS);
    }

    /** Whether {@code type} is, or extends, a class {@code names} names. */
    private static boolean is(Class<?> type, Set<String> names) {
        for (Class<?> current = type; current != null; current = current.getSuperclass()) {
            if (names.contains(current.getName())) return true;
        }
        return false;
    }

    @Override
    public Object resolveDependency(DependencyDescriptor descriptor, String requestingBeanName,
            Set<String> autowiredBeanNames, TypeConverter typeConverter) throws BeansException {
        Set<String> names = autowiredBeanNames != null ? autowiredBeanNames : new LinkedHashSet<>();
        Object value = super.resolveDependency(descriptor, requestingBeanName, names, typeConverter);
        if (requestingBeanName != null) injections.add(new Injection(requestingBeanName, descriptor, new LinkedHashSet<>(names)));
        return value;
    }

    /** Spring's candidates for a dependency: instances where they exist, otherwise types, so nothing is created. */
    Map<String, Object> candidates(String bean, Class<?> type, DependencyDescriptor descriptor) {
        return findAutowireCandidates(bean, type, descriptor);
    }

    /** Spring's choice among several candidates: primary, then priority, then name. */
    String choose(Map<String, Object> candidates, DependencyDescriptor descriptor) {
        return determineAutowireCandidate(candidates, descriptor);
    }

    /** The constructors bean post-processors select (`@Autowired`, a single constructor), as at creation. */
    Constructor<?>[] constructors(Class<?> type, String bean) {
        return determineConstructorsFromBeanPostProcessors(type, bean);
    }
}
