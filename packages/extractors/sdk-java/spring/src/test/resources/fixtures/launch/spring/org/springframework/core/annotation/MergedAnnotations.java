package org.springframework.core.annotation;

import java.lang.annotation.Annotation;
import java.util.Arrays;

/** Stand-in: a class's annotations, by name. */
public final class MergedAnnotations {
    private final Class<?> type;

    private MergedAnnotations(Class<?> type) {
        this.type = type;
    }

    public static MergedAnnotations from(Class<?> type) {
        return new MergedAnnotations(type);
    }

    public boolean isPresent(String name) {
        return Arrays.stream(type.getAnnotations()).map(Annotation::annotationType).anyMatch(each -> each.getName().equals(name));
    }
}
