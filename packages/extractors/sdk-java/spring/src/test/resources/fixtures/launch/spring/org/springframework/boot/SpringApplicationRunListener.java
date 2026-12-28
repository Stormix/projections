package org.springframework.boot;

import java.time.Duration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.ConfigurableEnvironment;

/** Stand-in: listens to a run's steps. */
public interface SpringApplicationRunListener {
    default void environmentPrepared(Object bootstrapContext, ConfigurableEnvironment environment) {}

    default void contextLoaded(ConfigurableApplicationContext context) {}

    default void started(ConfigurableApplicationContext context, Duration timeTaken) {}

    default void failed(ConfigurableApplicationContext context, Throwable exception) {}
}
