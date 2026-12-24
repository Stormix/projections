package com.githubnext.projections.extractor.testing;

import com.githubnext.projections.extractor.schema.Extraction;
import java.util.List;

/**
 * What {@link Preservation#compose} found when an extension preserved its built-in: both extractions, normalized (each
 * item list in order of ID), and the IDs of the items the extension adds, for the extension's own assertions.
 *
 * @param builtIn the built-in's extraction, normalized
 * @param extraction the extension's extraction, normalized
 * @param added the IDs of the entities and relationships the extension adds, in order (UTF-16 code units)
 */
public record Composition(Extraction builtIn, Extraction extraction, List<String> added) {
    /**
     * What an extension that preserved its built-in drew.
     *
     * @param builtIn the built-in's extraction, normalized
     * @param extraction the extension's extraction, normalized
     * @param added the IDs of the items the extension adds
     */
    public Composition {
        added = List.copyOf(added);
    }
}
