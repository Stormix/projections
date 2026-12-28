package org.springframework.beans.factory.support;

import org.springframework.beans.factory.config.BeanPostProcessor;

/** Stand-in: a post-processor of each bean's definition, before the bean is initialized. */
public interface MergedBeanDefinitionPostProcessor extends BeanPostProcessor {
    void postProcessMergedBeanDefinition(RootBeanDefinition definition, Class<?> type, String name);
}
