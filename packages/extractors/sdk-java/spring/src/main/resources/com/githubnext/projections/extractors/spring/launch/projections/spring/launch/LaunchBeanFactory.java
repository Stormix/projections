package projections.spring.launch;

import java.util.Collections;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.beans.factory.support.RootBeanDefinition;

/**
 * The bean factory a launch gives a non-web application ({@link Start}): Spring's own, except that the beans that
 * change a database when they are initialized ({@link Databases}) are created with their dependencies as usual, but
 * not initialized. A helper that reads more of the factory extends it ({@link Start#beanFactory}).
 */
public class LaunchBeanFactory extends DefaultListableBeanFactory {
    /** The beans whose database initialization did not run. */
    private final Set<String> uninitialized = Collections.synchronizedSet(new TreeSet<>());

    @Override
    protected void invokeInitMethods(String beanName, Object bean, RootBeanDefinition mbd) throws Throwable {
        if (Databases.initializes(bean.getClass())) {
            uninitialized.add(beanName);
            return;
        }
        super.invokeInitMethods(beanName, bean, mbd);
    }

    /** The beans whose database initialization did not run, by name. */
    public Set<String> uninitialized() {
        return uninitialized;
    }
}
