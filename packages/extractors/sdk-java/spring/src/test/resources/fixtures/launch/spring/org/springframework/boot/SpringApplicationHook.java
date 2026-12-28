package org.springframework.boot;

/** Stand-in: gives each run a listener. */
@FunctionalInterface
public interface SpringApplicationHook {
    SpringApplicationRunListener getRunListener(SpringApplication application);
}
