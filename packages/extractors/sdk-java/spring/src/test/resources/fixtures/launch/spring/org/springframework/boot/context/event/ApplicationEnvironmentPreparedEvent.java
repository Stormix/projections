package org.springframework.boot.context.event;

import org.springframework.core.env.ConfigurableEnvironment;

/** Stand-in: the environment is prepared, and the configuration files are read as it is. */
public class ApplicationEnvironmentPreparedEvent {
    private final ConfigurableEnvironment environment;

    public ApplicationEnvironmentPreparedEvent(ConfigurableEnvironment environment) {
        this.environment = environment;
    }

    public ConfigurableEnvironment getEnvironment() {
        return environment;
    }
}
