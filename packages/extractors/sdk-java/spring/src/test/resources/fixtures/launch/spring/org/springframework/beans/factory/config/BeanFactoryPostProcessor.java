package org.springframework.beans.factory.config;

/** Stand-in: a bean factory post-processor, called once every bean is defined. */
@FunctionalInterface
public interface BeanFactoryPostProcessor {
    void postProcessBeanFactory(ConfigurableListableBeanFactory beanFactory);
}
