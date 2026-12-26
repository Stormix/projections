package com.githubnext.projections.extractors.jpa;

import java.util.List;

/**
 * An enum a column stores, as the scanned sources declare it.
 *
 * @param name its simple name
 * @param values its constants, in order
 * @param span where it is declared
 */
public record Enumeration(String name, List<String> values, Span span) {
    /**
     * An enum, its constants copied.
     *
     * @param name its simple name
     * @param values its constants, in order
     * @param span where it is declared
     */
    public Enumeration {
        values = List.copyOf(values);
    }
}
