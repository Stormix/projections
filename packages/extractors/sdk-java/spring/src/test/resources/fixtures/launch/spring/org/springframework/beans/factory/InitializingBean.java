package org.springframework.beans.factory;

/** Stand-in: a bean with an initialization of its own. */
public interface InitializingBean {
    void afterPropertiesSet() throws Exception;
}
