package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * A type as written: {@code List<Pet>}, {@code byte[]}, {@code Int?}.
 *
 * @param path the name as written, by segment: {@code ["java", "util", "List"]} or {@code ["List"]}
 * @param args its type arguments: {@code Pet} in {@code List<Pet>}
 * @param array Java array dimensions
 * @param nullable Kotlin's {@code ?}
 */
public record TypeRef(List<String> path, List<TypeRef> args, int array, boolean nullable) {
    /**
     * A type.
     *
     * @param path the name as written, by segment
     * @param args its type arguments
     * @param array Java array dimensions
     * @param nullable Kotlin's {@code ?}
     */
    public TypeRef {
        Objects.requireNonNull(path, "path");
        Objects.requireNonNull(args, "args");
    }

    /**
     * The type's simple name: {@code Pet} for {@code com.example.Pet}.
     *
     * @return the last segment, or {@code ""}
     */
    public String simple() {
        return path.isEmpty() ? "" : path.get(path.size() - 1);
    }

    /**
     * The type as written, without Kotlin's {@code ?}.
     *
     * @return the type's text
     */
    public String display() {
        StringBuilder text = new StringBuilder(String.join(".", path));
        if (!args.isEmpty()) {
            List<String> written = new ArrayList<>();
            for (TypeRef arg : args) {
                written.add(arg.display());
            }
            text.append('<').append(String.join(", ", written)).append('>');
        }
        text.append("[]".repeat(array));
        return text.toString();
    }
}
