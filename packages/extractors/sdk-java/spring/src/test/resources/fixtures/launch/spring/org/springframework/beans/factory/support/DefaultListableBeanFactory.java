package org.springframework.beans.factory.support;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;

/** Stand-in: creates each bean, post-processes its definition, then initializes it as Spring does. */
public class DefaultListableBeanFactory implements ConfigurableListableBeanFactory {
    private final Map<String, Object> singletons = new LinkedHashMap<>();
    private final List<BeanPostProcessor> processors = new ArrayList<>();

    @Override
    public void addBeanPostProcessor(BeanPostProcessor processor) {
        processors.add(processor);
    }

    @Override
    public void registerSingleton(String name, Object singleton) {
        singletons.put(name, singleton);
    }

    @Override
    public Object getSingleton(String name) {
        return singletons.get(name);
    }

    @Override
    public String[] getBeanDefinitionNames() {
        return singletons.keySet().toArray(String[]::new);
    }

    /** Creates the bean {@code name} of {@code type}, and initializes it. */
    public Object createBean(String name, Class<?> type) {
        try {
            Object bean = type.getDeclaredConstructor().newInstance();
            RootBeanDefinition definition = new RootBeanDefinition();
            for (BeanPostProcessor processor : processors) {
                if (processor instanceof MergedBeanDefinitionPostProcessor merged) {
                    merged.postProcessMergedBeanDefinition(definition, type, name);
                }
            }
            singletons.put(name, bean);
            invokeInitMethods(name, bean, definition);
            return bean;
        } catch (RuntimeException error) {
            throw error;
        } catch (Throwable error) {
            throw new IllegalStateException("Error creating bean with name '" + name + "'", error);
        }
    }

    protected void invokeInitMethods(String beanName, Object bean, RootBeanDefinition mbd) throws Throwable {
        if (bean instanceof InitializingBean initializing && !mbd.isExternallyManagedInitMethod("afterPropertiesSet")) {
            initializing.afterPropertiesSet();
        }
    }
}
