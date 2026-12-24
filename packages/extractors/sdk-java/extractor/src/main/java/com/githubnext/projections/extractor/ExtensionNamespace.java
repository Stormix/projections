package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import java.util.List;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * An extension's own prefix for the IDs of the items it draws, {@code <name>:<key>}, so they never collide with a
 * built-in's: a lowercase name of letters and digits in hyphen-separated words, not one the built-in reserves.
 */
public final class ExtensionNamespace {
    private static final Pattern NAME = Pattern.compile("^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$");

    private final String name;

    /**
     * The namespace {@code name}, which {@code reserved} (the built-in's) must not hold.
     *
     * @param name the namespace, such as {@code larkspur} or {@code my-module}
     * @param reserved the namespaces the built-in reserves for its own items
     * @throws IllegalArgumentException the name isn't a namespace, or the built-in reserves it
     */
    public ExtensionNamespace(String name, List<String> reserved) {
        Objects.requireNonNull(name, "name");
        if (!NAME.matcher(name).matches()) {
            throw new IllegalArgumentException(Json.quote(name)
                    + " isn't a namespace: it's lowercase letters and digits in hyphen-separated words, starting with a letter");
        }
        if (reserved.contains(name)) {
            throw new IllegalArgumentException("The namespace " + Json.quote(name) + " is reserved by the built-in");
        }
        this.name = name;
    }

    /**
     * The namespace's name.
     *
     * @return the name
     */
    public String name() {
        return name;
    }

    /**
     * The ID {@code <name>:<key>} of the item {@code key} in this namespace.
     *
     * @param key the item's key in the namespace, nonempty
     * @return the ID
     * @throws IllegalArgumentException the key is empty
     */
    public String id(String key) {
        if (key == null || key.isEmpty()) {
            throw new IllegalArgumentException("An ID in the namespace " + name + " needs a nonempty key");
        }
        return name + ":" + key;
    }

    @Override
    public String toString() {
        return name;
    }
}
