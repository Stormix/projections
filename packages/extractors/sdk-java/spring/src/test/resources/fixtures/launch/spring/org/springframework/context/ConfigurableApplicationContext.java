package org.springframework.context;

import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.core.env.ConfigurableEnvironment;

/** Stand-in: the application's context. */
public interface ConfigurableApplicationContext {
    ConfigurableListableBeanFactory getBeanFactory();

    ConfigurableEnvironment getEnvironment();

    void addBeanFactoryPostProcessor(BeanFactoryPostProcessor processor);

    boolean isActive();

    void close();
}
