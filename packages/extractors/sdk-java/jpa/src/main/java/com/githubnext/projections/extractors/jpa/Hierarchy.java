package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Mapped;
import com.githubnext.projections.extractors.jpa.Mapper.MappedEntity;
import com.githubnext.projections.extractors.jpa.Mapper.Overrides;
import com.githubnext.projections.extractors.jpa.Mapper.Strategy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Entities and their inheritance: each entity's name, its parent entity and hierarchy root, the root's
 * {@code @Inheritance} strategy, and the table it maps to, with the attributes it maps there.
 */
final class Hierarchy {
    private Hierarchy() {}

    /** The class a type extends, when the scanned sources declare it; else -1. */
    static int superclass(Mapper m, int type) {
        At at = m.index.around(type);
        for (Supertype supertype : m.index.types.get(type).declaration().supertypes()) {
            int found = m.index.resolve(at, supertype.type().path());
            boolean superclass = found >= 0
                    && (supertype.constructed() || m.index.types.get(found).declaration().kind() == TypeKind.CLASS);
            if (superclass) {
                return found;
            }
        }
        return -1;
    }

    /**
     * Records a class the scanned sources don't declare that {@code type} extends: what it maps, such as a mapped
     * superclass's identifier, is missing from the mapping.
     */
    private static void missingSuperclass(Mapper m, int type) {
        Index.Declared declared = m.index.types.get(type);
        At at = m.index.around(type);
        for (Supertype supertype : declared.declaration().supertypes()) {
            if (supertype.constructed() && m.index.resolve(at, supertype.type().path()) < 0) {
                TypeDeclaration declaration = declared.declaration();
                m.unresolved(m.path(declared.file()) + ":" + declaration.line() + ": " + declaration.name()
                        + " extends " + supertype.type().display()
                        + ", which the scanned sources don't declare; what it maps isn't read");
                return;
            }
        }
    }

    /**
     * The attributes a type declares, after those of the mapped superclasses above it up to its nearest entity
     * ancestor.
     */
    static List<Attr> ownAttributes(Mapper m, int type) {
        List<Integer> chain = new ArrayList<>();
        chain.add(type);
        int current = superclass(m, type);
        while (current >= 0 && !chain.contains(current)) {
            if (m.byType.containsKey(current)) {
                break;
            }
            if (m.typeAnnotation(current, "MappedSuperclass") != null) {
                chain.add(current);
            }
            current = superclass(m, current);
        }
        List<Attr> attributes = new ArrayList<>();
        for (int at = chain.size() - 1; at >= 0; at--) {
            int each = chain.get(at);
            At inside = m.index.inside(each);
            for (Field field : m.index.types.get(each).declaration().fields()) {
                attributes.add(new Attr(field, inside));
            }
        }
        return attributes;
    }

    /** The entity ancestors of an entity, its root first. */
    static List<Integer> ancestors(Mapper m, int entity) {
        List<Integer> ancestors = new ArrayList<>();
        int current = m.entities.get(entity).parent;
        while (current >= 0 && !ancestors.contains(current) && current != entity) {
            ancestors.add(current);
            current = m.entities.get(current).parent;
        }
        Collections.reverse(ancestors);
        return ancestors;
    }

    private static Strategy strategy(Mapper m, int type) {
        Annotation inheritance = m.typeAnnotation(type, "Inheritance");
        String strategy = Jpa.constant(Jpa.arg(inheritance, "strategy"));
        if ("JOINED".equals(strategy)) {
            return Strategy.JOINED;
        } else if ("TABLE_PER_CLASS".equals(strategy)) {
            return Strategy.TABLE_PER_CLASS;
        } else {
            return Strategy.SINGLE_TABLE;
        }
    }

    /** A table's namespace: its schema, qualified by its catalog; null for none. */
    static String namespace(Mapper m, At at, Annotation annotation) {
        List<String> parts = new ArrayList<>();
        for (String name : List.of("catalog", "schema")) {
            String part = m.text(at, annotation, name);
            if (part != null) {
                parts.add(part);
            }
        }
        List<String> physical = new ArrayList<>();
        for (String part : parts) {
            physical.add(m.naming.namespace(part));
        }
        return physical.isEmpty() ? null : String.join(".", physical);
    }

    private static TableKey ownTable(Mapper m, int entity) {
        int type = m.entities.get(entity).type;
        At at = m.index.inside(type);
        Annotation table = m.typeAnnotation(type, "Table");
        String name = m.text(at, table, "name");
        String logical = name != null ? name : m.entities.get(entity).name;
        return new TableKey(namespace(m, at, table), m.naming.table(logical));
    }

    private static TableKey tableOf(Mapper m, int entity) {
        MappedEntity mapped = m.entities.get(entity);
        boolean abstractType = m.index.types.get(mapped.type).declaration().modifiers().contains("abstract");
        if (mapped.strategy == Strategy.SINGLE_TABLE && mapped.root != entity) {
            return ownTable(m, mapped.root);
        } else if (mapped.strategy == Strategy.TABLE_PER_CLASS && abstractType) {
            return null;
        } else {
            return ownTable(m, entity);
        }
    }

    /** Each entity's parent, root, strategy and table. */
    static void relate(Mapper m) {
        for (int entity = 0; entity < m.entities.size(); entity++) {
            int current = superclass(m, m.entities.get(entity).type);
            List<Integer> seen = new ArrayList<>();
            seen.add(m.entities.get(entity).type);
            while (current >= 0 && !seen.contains(current)) {
                Integer parent = m.byType.get(current);
                if (parent != null) {
                    m.entities.get(entity).parent = parent;
                    m.entities.get(parent).extended = true;
                    break;
                }
                seen.add(current);
                current = superclass(m, current);
            }
            if (current < 0) {
                missingSuperclass(m, seen.get(seen.size() - 1));
            }
        }
        for (int entity = 0; entity < m.entities.size(); entity++) {
            List<Integer> ancestors = ancestors(m, entity);
            int root = ancestors.isEmpty() ? entity : ancestors.get(0);
            m.entities.get(entity).root = root;
            m.entities.get(entity).strategy = strategy(m, m.entities.get(root).type);
        }
        for (int entity = 0; entity < m.entities.size(); entity++) {
            m.entities.get(entity).table = tableOf(m, entity);
        }
    }

    /** The table an entity maps its attributes to, created, with the attributes; null for an entity without one. */
    static Mapped tables(Mapper m, int entity) {
        MappedEntity mapped = m.entities.get(entity);
        if (mapped.table == null) {
            return null;
        }
        TableKey table = mapped.table;
        List<Attr> attributes = new ArrayList<>();
        if (mapped.strategy == Strategy.TABLE_PER_CLASS) {
            for (int ancestor : ancestors(m, entity)) {
                attributes.addAll(ownAttributes(m, m.entities.get(ancestor).type));
            }
        }
        attributes.addAll(ownAttributes(m, mapped.type));
        At at = m.index.inside(mapped.type);
        TypeDeclaration declaration = m.index.types.get(mapped.type).declaration();
        m.schema.ensure(table, Origin.ENTITY, m.span(at, declaration.line()));
        Overrides overrides = Attributes.overrides(m, at, declaration.annotations(), false);
        List<Item> items = Attributes.expand(m, attributes, overrides, false, 0);
        return new Mapped(entity, table, mapped.strategy == Strategy.SINGLE_TABLE && mapped.root != entity, items);
    }
}
