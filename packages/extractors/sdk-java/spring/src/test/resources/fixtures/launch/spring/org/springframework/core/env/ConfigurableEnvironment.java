package org.springframework.core.env;

/** Stand-in: the environment, its property sources first, then system properties. */
public interface ConfigurableEnvironment {
    MutablePropertySources getPropertySources();

    String getProperty(String name);

    String[] getActiveProfiles();

    void setActiveProfiles(String... profiles);
}
