package org.springframework.context;

/** Stand-in: listens to an application's events. */
@FunctionalInterface
public interface ApplicationListener<E> {
    void onApplicationEvent(E event);
}
