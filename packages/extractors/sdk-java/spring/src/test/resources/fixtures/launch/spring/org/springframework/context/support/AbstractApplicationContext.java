package org.springframework.context.support;

import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.LifecycleProcessor;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.StandardEnvironment;

/**
 * Stand-in: refreshing creates a bean of each registered class and of each class nested in it, then starts what the
 * lifecycle processor starts: by default, the web server, which it records as a system property.
 */
public abstract class AbstractApplicationContext implements ConfigurableApplicationContext {
    public static final String LIFECYCLE_PROCESSOR_BEAN_NAME = "lifecycleProcessor";

    private final DefaultListableBeanFactory beanFactory;
    private final List<Class<?>> sources = new ArrayList<>();
    private final List<BeanFactoryPostProcessor> processors = new ArrayList<>();
    private ConfigurableEnvironment environment = new StandardEnvironment();
    private LifecycleProcessor lifecycle;
    private boolean active;

    protected AbstractApplicationContext(DefaultListableBeanFactory beanFactory) {
        this.beanFactory = beanFactory;
    }

    public void setEnvironment(ConfigurableEnvironment environment) {
        this.environment = environment;
    }

    public void register(List<Class<?>> types) {
        sources.addAll(types);
    }

    public void refresh() {
        processors.forEach(processor -> processor.postProcessBeanFactory(beanFactory));
        for (Class<?> source : sources) {
            beanFactory.createBean(name(source), source);
            for (Class<?> nested : source.getDeclaredClasses()) beanFactory.createBean(name(nested), nested);
        }
        lifecycle = beanFactory.getSingleton(LIFECYCLE_PROCESSOR_BEAN_NAME) instanceof LifecycleProcessor own
                ? own
                : new LifecycleProcessor() {
                    @Override
                    public void onRefresh() {
                        System.setProperty("stand-in.server", "started");
                    }

                    @Override
                    public void onClose() {}

                    @Override
                    public void start() {}

                    @Override
                    public void stop() {}

                    @Override
                    public boolean isRunning() {
                        return false;
                    }
                };
        lifecycle.onRefresh();
        active = true;
    }

    private static String name(Class<?> type) {
        String simple = type.getSimpleName();
        return Character.toLowerCase(simple.charAt(0)) + simple.substring(1);
    }

    @Override
    public DefaultListableBeanFactory getBeanFactory() {
        return beanFactory;
    }

    @Override
    public ConfigurableEnvironment getEnvironment() {
        return environment;
    }

    @Override
    public void addBeanFactoryPostProcessor(BeanFactoryPostProcessor processor) {
        processors.add(processor);
    }

    @Override
    public boolean isActive() {
        return active;
    }

    @Override
    public void close() {
        if (lifecycle != null) lifecycle.onClose();
        active = false;
    }
}
