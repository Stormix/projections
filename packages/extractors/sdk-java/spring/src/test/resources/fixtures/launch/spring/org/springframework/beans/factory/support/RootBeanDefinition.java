package org.springframework.beans.factory.support;

import java.util.HashSet;
import java.util.Set;

/** Stand-in: a bean's definition, with the init methods managed elsewhere. */
public class RootBeanDefinition {
    private final Set<String> externallyManaged = new HashSet<>();

    public void registerExternallyManagedInitMethod(String method) {
        externallyManaged.add(method);
    }

    public boolean isExternallyManagedInitMethod(String method) {
        return externallyManaged.contains(method);
    }
}
