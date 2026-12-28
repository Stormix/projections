package org.springframework.context.annotation;

import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.context.support.AbstractApplicationContext;

/** Stand-in: a non-web context. */
public class AnnotationConfigApplicationContext extends AbstractApplicationContext {
    public AnnotationConfigApplicationContext() {
        this(new DefaultListableBeanFactory());
    }

    public AnnotationConfigApplicationContext(DefaultListableBeanFactory beanFactory) {
        super(beanFactory);
    }
}
