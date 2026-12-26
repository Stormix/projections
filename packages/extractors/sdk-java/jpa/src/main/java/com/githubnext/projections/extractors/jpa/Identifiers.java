package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.KeyColumn;
import com.githubnext.projections.extractors.jpa.Mapper.MappedEntity;
import com.githubnext.projections.extractors.jpa.Mapper.Overrides;
import com.githubnext.projections.extractors.jpa.Mapper.Shape;
import com.githubnext.projections.extractors.jpa.Mapper.Strategy;
import java.util.ArrayList;
import java.util.List;

/**
 * What each attribute maps to, and primary keys: the columns of each entity's identifier, as the tables and join tables
 * that reference the entity see them.
 */
final class Identifiers {
    private Identifiers() {}

    /**
     * The root entity's identifier columns: basic {@code @Id} attributes, an {@code @EmbeddedId}'s attributes, and the
     * foreign key of an {@code @Id} relationship (a derived identity).
     */
    private static List<KeyColumn> rootKey(Mapper m, int entity) {
        int type = m.entities.get(entity).type;
        At at = m.index.inside(type);
        Overrides overrides = Attributes.overrides(m, at, m.index.types.get(type).declaration().annotations(), false);
        List<Item> items = Attributes.expand(m, Hierarchy.ownAttributes(m, type), overrides, false, 0);
        List<KeyColumn> key = new ArrayList<>();
        for (Item item : items) {
            if (!item.id()) {
                continue;
            }
            Shape shape = shape(m, item.attr());
            if (shape == Shape.BASIC) {
                String logical = Attributes.logical(m, item);
                TypeRef declared = item.attr().field().type();
                key.add(new KeyColumn(logical, m.naming.column(logical), declared == null ? "" : declared.display()));
            } else if (shape == Shape.MANY_TO_ONE || shape == Shape.ONE_TO_ONE) {
                int target = Relations.target(m, item.attr());
                if (target < 0) {
                    continue;
                }
                for (JoinColumns.Join join : JoinColumns.itemJoins(m, item, target)) {
                    key.add(new KeyColumn(join.name(), join.name(), join.type()));
                }
            }
        }
        return key;
    }

    /** A joined subclass's key: its parent's, renamed by {@code @PrimaryKeyJoinColumn}s. */
    private static List<KeyColumn> joinedKey(Mapper m, int entity, int parent) {
        int type = m.entities.get(entity).type;
        At at = m.index.inside(type);
        List<Annotation> joins = new ArrayList<>();
        Annotation single = m.typeAnnotation(type, "PrimaryKeyJoinColumn");
        if (single != null) {
            joins.add(single);
        }
        Annotation list = m.typeAnnotation(type, "PrimaryKeyJoinColumns");
        if (list != null) {
            joins.addAll(Jpa.nested(Jpa.arg(list, "value")));
        }
        List<KeyColumn> parentKey = keyColumns(m, parent);
        List<KeyColumn> key = new ArrayList<>(parentKey);
        for (int position = 0; position < joins.size(); position++) {
            Annotation join = joins.get(position);
            // Each declaration renames the parent key column it references, or the one in its position.
            String named = m.text(at, join, "referencedColumnName");
            String referenced = named == null ? null : m.naming.column(named);
            int renamed = position;
            if (referenced != null) {
                renamed = -1;
                for (int each = 0; each < parentKey.size(); each++) {
                    if (parentKey.get(each).name().equals(referenced)) {
                        renamed = each;
                        break;
                    }
                }
            }
            String name = m.text(at, join, "name");
            if (renamed >= 0 && renamed < key.size() && name != null) {
                KeyColumn column = key.get(renamed);
                key.set(renamed, new KeyColumn(name, m.naming.column(name), column.type()));
            }
        }
        return key;
    }

    /** The columns of an entity's primary key. */
    static List<KeyColumn> keyColumns(Mapper m, int entity) {
        List<KeyColumn> cached = m.keys.get(entity);
        if (cached != null) {
            return new ArrayList<>(cached);
        }
        // An identity derived from a relationship that leads back here has no key yet.
        if (!m.resolving.add(entity)) {
            return new ArrayList<>();
        }
        MappedEntity mapped = m.entities.get(entity);
        List<KeyColumn> key;
        if (mapped.parent >= 0 && mapped.strategy == Strategy.JOINED) {
            key = joinedKey(m, entity, mapped.parent);
        } else if (mapped.parent >= 0) {
            key = keyColumns(m, mapped.root);
        } else {
            key = rootKey(m, entity);
        }
        m.resolving.remove(entity);
        m.keys.put(entity, List.copyOf(key));
        return new ArrayList<>(key);
    }


    /** What an attribute maps to. */
    static Shape shape(Mapper m, Attr attr) {
        if (m.fieldAnnotation(attr, "ManyToOne") != null) {
            return Shape.MANY_TO_ONE;
        }
        Boolean oneToOne = mappedBy(m, attr, "OneToOne");
        Boolean oneToMany = mappedBy(m, attr, "OneToMany");
        Boolean manyToMany = mappedBy(m, attr, "ManyToMany");
        if (Boolean.TRUE.equals(oneToOne) || Boolean.TRUE.equals(oneToMany) || Boolean.TRUE.equals(manyToMany)) {
            return Shape.INVERSE;
        } else if (oneToOne != null) {
            return Shape.ONE_TO_ONE;
        } else if (oneToMany != null) {
            return Shape.ONE_TO_MANY;
        } else if (manyToMany != null) {
            return Shape.MANY_TO_MANY;
        } else if (m.fieldAnnotation(attr, "ElementCollection") != null) {
            return Shape.COLLECTION;
        } else {
            return Shape.BASIC;
        }
    }

    /**
     * Whether the relationship {@code simple} on an attribute is mapped by another's ({@code mappedBy}); null when it
     * has none. {@code mappedBy = ""} is JPA's default, the owning side; a name the sources don't resolve still names
     * an
     * inverse.
     */
    private static Boolean mappedBy(Mapper m, Attr attr, String simple) {
        Annotation annotation = m.fieldAnnotation(attr, simple);
        if (annotation == null) {
            return null;
        }
        Expr expr = Jpa.arg(annotation, "mappedBy");
        if (expr == null) {
            return false;
        }
        String text = m.index.text(attr.at(), expr);
        return text == null || !text.isEmpty();
    }
}
