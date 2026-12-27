package projections.spring;

import java.lang.reflect.AnnotatedElement;
import java.lang.reflect.Array;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.core.annotation.MergedAnnotation;
import org.springframework.core.annotation.MergedAnnotations;

/**
 * The annotations on a class or method, and the annotations those are annotated with: the convention facts a team's
 * stage reads its own stereotypes and factory conventions from. Read as Spring merges them, so an attribute an
 * annotation aliases ({@code @AliasFor}) has the value it was given.
 */
final class Annotations {
    private Annotations() {}

    /**
     * Each annotation on {@code element}, nearest first and each type once: its type, its distance (0 for one written on
     * the element, 1 for an annotation of one of those, and so on) and its attributes. None when {@code element} is
     * null, or when reading them fails in any way (an annotation whose class the classpath lacks), which never fails the
     * extraction.
     */
    static List<Map<String, Object>> of(AnnotatedElement element) {
        if (element == null) return List.of();
        try {
            List<Map<String, Object>> found = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            MergedAnnotations.from(element).stream().forEach(annotation -> {
                String type = annotation.getType().getName();
                if (Constants.UNRECORDED_ANNOTATIONS.contains(type) || !seen.add(type)) return;
                Map<String, Object> facts = new LinkedHashMap<>();
                facts.put("type", type);
                facts.put("distance", annotation.getDistance());
                facts.put("attributes", value(annotation.asMap(MergedAnnotation.Adapt.CLASS_TO_STRING, MergedAnnotation.Adapt.ANNOTATION_TO_MAP)));
                found.add(facts);
            });
            return found;
        } catch (RuntimeException | LinkageError unreadable) {
            return List.of();
        }
    }

    /**
     * An attribute's value as JSON writes it: text, a boolean, a whole number, a list, or an object (a nested
     * annotation); an enum by its constant's name, a class by its name, and any other value (a character, a fraction)
     * as its text.
     */
    private static Object value(Object value) {
        if (value == null || value instanceof String || value instanceof Boolean) return value;
        if (value instanceof Integer || value instanceof Long || value instanceof Short || value instanceof Byte) return ((Number) value).longValue();
        if (value instanceof Enum<?> constant) return constant.name();
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> object = new LinkedHashMap<>();
            map.forEach((name, item) -> object.put(String.valueOf(name), value(item)));
            return object;
        }
        if (value.getClass().isArray()) {
            List<Object> items = new ArrayList<>();
            for (int index = 0; index < Array.getLength(value); index++) items.add(value(Array.get(value, index)));
            return items;
        }
        return String.valueOf(value);
    }
}
