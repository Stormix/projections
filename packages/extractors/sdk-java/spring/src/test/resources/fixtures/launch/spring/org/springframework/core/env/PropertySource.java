package org.springframework.core.env;

/** Stand-in: a named source of properties. */
public abstract class PropertySource<T> {
    private final String name;

    protected PropertySource(String name) {
        this.name = name;
    }

    public String getName() {
        return name;
    }

    public abstract Object getProperty(String name);
}
