package org.springframework.beans.factory.config;

/** Stand-in: the bean factory a context has. */
public interface ConfigurableListableBeanFactory {
    void addBeanPostProcessor(BeanPostProcessor processor);

    void registerSingleton(String name, Object singleton);

    Object getSingleton(String name);

    String[] getBeanDefinitionNames();
}
