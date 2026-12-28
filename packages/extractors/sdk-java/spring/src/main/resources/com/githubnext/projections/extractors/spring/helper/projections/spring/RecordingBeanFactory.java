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
import org.springframework.beans.factory.support.RootBeanDefinition;
import projections.spring.launch.LaunchBeanFactory;

/**
 * The application's own bean factory, recording each dependency it resolves: the
 * requesting bean, the injection point and the bean names Spring chose. Resolution
 * itself is unchanged. The launch's factory, which it extends, leaves the beans that
 * change a database uninitialized ({@link LaunchBeanFactory}).
 */
final class RecordingBeanFactory extends LaunchBeanFactory {
    record Injection(String bean, DependencyDescriptor descriptor, Set<String> names) {}

    final List<Injection> injections = Collections.synchronizedList(new ArrayList<>());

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
        super.invokeInitMethods(beanName, bean, mbd);
        if (is(bean.getClass(), Set.of(Constants.ENTITY_MANAGER_FACTORY_BEAN))) bootstrapped.add(beanName);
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
