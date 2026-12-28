package org.springframework.core.env;

import java.util.ArrayList;
import java.util.List;

/** Stand-in: property sources in order of precedence; one added again replaces the one of its name. */
public class MutablePropertySources {
    private final List<PropertySource<?>> sources = new ArrayList<>();

    public void addFirst(PropertySource<?> source) {
        sources.removeIf(each -> each.getName().equals(source.getName()));
        sources.add(0, source);
    }

    Object get(String name) {
        for (PropertySource<?> source : sources) {
            Object value = source.getProperty(name);
            if (value != null) return value;
        }
        return System.getProperty(name);
    }
}
