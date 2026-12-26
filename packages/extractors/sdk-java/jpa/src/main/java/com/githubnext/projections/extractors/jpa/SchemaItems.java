package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Relationship;
import java.util.List;

/**
 * The {@code database/v0} entities and relationships a mapped schema draws ({@link JpaSchema#entities}): each table,
 * its
 * columns, keys and indexes, the foreign keys between them, and the enums columns store, in the order they're drawn.
 *
 * @param entities the entities
 * @param relationships the relationships
 */
public record SchemaItems(List<Entity> entities, List<Relationship> relationships) {
    /**
     * The items, their lists copied.
     *
     * @param entities the entities
     * @param relationships the relationships
     */
    public SchemaItems {
        entities = List.copyOf(entities);
        relationships = List.copyOf(relationships);
    }
}
