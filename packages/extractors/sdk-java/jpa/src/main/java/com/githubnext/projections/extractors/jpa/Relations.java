package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.JoinColumns.Join;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Mapped;
import com.githubnext.projections.extractors.jpa.Mapper.Shape;
import java.util.ArrayList;
import java.util.List;

/**
 * The second pass: the foreign keys of join columns and the relationships that own them, and the collection-valued
 * attributes' tables ({@link JoinTables}, {@link CollectionTables}).
 */
final class Relations {
    private static final List<String> RELATIONSHIPS = List.of("ManyToOne", "OneToOne", "OneToMany", "ManyToMany");

    /** The relationships among {@link #RELATIONSHIPS} whose attribute's type is its target: the to-one ones. */
    private static final int SINGLE = 2;

    /** Java's and Kotlin's set types, whose join and collection tables Hibernate keys by every column. */
    private static final List<String> SETS =
            List.of("Set", "HashSet", "LinkedHashSet", "SortedSet", "TreeSet", "NavigableSet", "MutableSet");

    private Relations() {}

    /** The entity a relationship attribute refers to, if the sources declare it (else -1), and the type it names. */
    record Target(int entity, List<String> path) {}

    /**
     * The entity a relationship or element collection attribute refers to: its {@code targetEntity}, or its type (a
     * collection's element type, a map's value type); -1 when it isn't one, which is recorded when it names a type.
     */
    static int target(Mapper m, Attr attr) {
        Target target = targetOf(m, attr);
        if (target == null) {
            return -1;
        }
        if (target.entity() < 0) {
            m.unresolved(m.path(attr.at().file()) + ":" + attr.field().line() + ": " + attr.field().name()
                    + "'s target " + String.join(".", target.path()) + " isn't an entity in the scanned sources");
        }
        return target.entity();
    }

    /** The entity a relationship attribute refers to and the type it names; null for a field without a type. */
    static Target targetOf(Mapper m, Attr attr) {
        int position = -1;
        Annotation relationship = null;
        for (int each = 0; each < RELATIONSHIPS.size() && relationship == null; each++) {
            relationship = m.fieldAnnotation(attr, RELATIONSHIPS.get(each));
            position = relationship == null ? -1 : each;
        }
        TypeRef type = attr.field().type();
        if (type == null) {
            return null;
        }
        // A to-one attribute's type is its target; a collection's is its element (a map's, its value).
        boolean single = position >= 0 && position < SINGLE;
        TypeRef element = single || type.args().isEmpty() ? type : type.args().get(type.args().size() - 1);
        List<String> named = Jpa.classLiteral(Jpa.arg(relationship, "targetEntity"));
        List<String> path = named != null ? new ArrayList<>(named) : element.path();
        int resolved = m.index.resolve(attr.at(), path);
        Integer found = resolved >= 0 ? m.byType.get(resolved) : null;
        return new Target(found == null ? -1 : found, path);
    }

    /**
     * A {@code @ManyToOne} or owning {@code @OneToOne}: join columns in {@code table} (the entity's, or an element
     * collection's for an embeddable element's), whose columns accept null when {@code nullable}.
     */
    static void owning(Mapper m, TableKey table, boolean nullable, Item item, boolean one) {
        Attr attr = item.attr();
        int target = target(m, attr);
        if (target < 0) {
            return;
        }
        TableKey targetTable = m.entities.get(target).table;
        if (targetTable == null) {
            return;
        }
        List<Join> joins = JoinColumns.itemJoins(m, item, target);
        ForeignKeys.Declared declared = ForeignKeys.itemForeignKey(m, item);
        Annotation relationship = m.fieldAnnotation(attr, one ? "OneToOne" : "ManyToOne");
        Boolean optional = m.flag(attr.at(), relationship, "optional");
        boolean required = item.id() || Boolean.FALSE.equals(optional) || Attributes.notNull(m, attr);
        boolean forced = nullable && !item.id();
        ForeignKeys.foreignKey(m, table, joins, targetTable, declared, attr,
                join -> forced || !(required || Boolean.FALSE.equals(join.nullable())));
        if (one && !item.id() && !joins.isEmpty()) {
            key(m, table, KeyKind.UNIQUE, names(joins), attr);
        }
    }

    /** The second pass: each relationship's foreign keys and join tables. */
    static void relations(Mapper m, Mapped mapped) {
        for (Item item : mapped.items()) {
            Shape shape = Identifiers.shape(m, item.attr());
            if (shape == Shape.MANY_TO_ONE || shape == Shape.ONE_TO_ONE) {
                owning(m, mapped.table(), mapped.nullable(), item, shape == Shape.ONE_TO_ONE);
            } else if (shape == Shape.ONE_TO_MANY) {
                JoinTables.oneToMany(m, mapped, item);
            } else if (shape == Shape.MANY_TO_MANY) {
                int target = target(m, item.attr());
                if (target >= 0) {
                    JoinTables.joinTable(m, mapped, item, target, false);
                }
            } else if (shape == Shape.COLLECTION) {
                CollectionTables.elementCollection(m, mapped, item);
            }
        }
    }

    static List<String> names(List<Join> joins) {
        List<String> names = new ArrayList<>();
        joins.forEach(join -> names.add(join.name()));
        return names;
    }

    static void key(Mapper m, TableKey table, KeyKind kind, List<String> columns, Attr attr) {
        Span span = m.span(attr.at(), attr.field().line());
        Table owner = m.schema.table(table);
        if (owner != null) {
            owner.addKey(new Key(kind, null, columns, null, false, span));
        }
    }

    static boolean isSet(Attr attr) {
        return attr.field().type() != null && SETS.contains(attr.field().type().simple());
    }

    static List<String> concat(List<String> first, List<String> second) {
        List<String> all = new ArrayList<>(first);
        all.addAll(second);
        return all;
    }
}
