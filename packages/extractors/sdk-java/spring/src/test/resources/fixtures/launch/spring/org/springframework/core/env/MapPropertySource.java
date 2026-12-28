package org.springframework.core.env;

import java.util.Map;

/** Stand-in: properties from a map. */
public class MapPropertySource extends PropertySource<Map<String, Object>> {
    private final Map<String, Object> properties;

    public MapPropertySource(String name, Map<String, Object> properties) {
        super(name);
        this.properties = properties;
    }

    @Override
    public Object getProperty(String name) {
        return properties.get(name);
    }
}
