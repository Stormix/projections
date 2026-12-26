package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.SortedMap;
import java.util.TreeMap;

/**
 * Maps the scanned sources' JPA annotations to the physical schema they describe, following the JPA specification's
 * defaults as Hibernate applies them. Entities are mapped in two passes: first every table with its own columns and
 * keys
 * ({@link Columns}), then the relationships ({@link Relations}), whose foreign keys need the tables they reference.
 * Here: the entities and their inheritance, annotation argument values, the attributes each maps (embedded objects
 * flattened) and the primary keys.
 */
final class Mapper {
    /** A primary key column as other tables reference it: the name JPA's defaults build on, before physical naming. */
    record KeyColumn(String logical, String name, String type) {}

    /** The attributes one entity maps to one table; a single-table subclass's columns accept null. */
    record Mapped(int entity, TableKey table, boolean nullable, List<Item> items) {}

    /** A field with where it is written. */
    record Attr(Field field, At at) {}

    /** An annotation with where it is written. */
    record Placed(Annotation annotation, At at) {}

    /** Join columns with where they are written. */
    record Joins(List<Annotation> annotations, At at) {}

    /**
     * A persistent attribute an entity maps, after flattening embedded objects.
     *
     * @param attr the attribute
     * @param column an {@code @AttributeOverride}'s {@code @Column}, which replaces the attribute's own; or null
     * @param joins an {@code @AssociationOverride}'s join columns; or null
     * @param id whether it is (part of) the primary key: {@code @Id}, or inside an {@code @EmbeddedId}
     */
    record Item(Attr attr, Placed column, Joins joins, boolean id) {}

    /** Overrides by attribute name: {@code @Column}s and {@code @JoinColumn}s. */
    static final class Overrides {
        final SortedMap<String, Placed> columns = new TreeMap<>(Text.CODE_POINTS);
        final SortedMap<String, Joins> joins = new TreeMap<>(Text.CODE_POINTS);

        /**
         * The overrides of the attributes inside the embedded attribute {@code name} ({@code address.city} is
         * {@code city} there), with {@code inner}'s own beneath them.
         */
        Overrides within(String name, Overrides inner) {
            String prefix = name + ".";
            Overrides merged = inner;
            columns.forEach((key, value) -> {
                if (key.startsWith(prefix)) {
                    merged.columns.put(key.substring(prefix.length()), value);
                }
            });
            joins.forEach((key, value) -> {
                if (key.startsWith(prefix)) {
                    merged.joins.put(key.substring(prefix.length()), value);
                }
            });
            return merged;
        }
    }

    /** An inheritance strategy. */
    enum Strategy {
        SINGLE_TABLE,
        JOINED,
        TABLE_PER_CLASS,
    }

    /** An entity: its type, name, parent entity and hierarchy root, the root's strategy and its table. */
    static final class MappedEntity {
        final int type;
        final String name;
        /** Its parent entity, or -1. */
        int parent = -1;
        int root;
        Strategy strategy = Strategy.SINGLE_TABLE;
        /** Whether another entity extends it. */
        boolean extended;
        /** Its table: none for an abstract root of table-per-class inheritance. */
        TableKey table;

        MappedEntity(int type, String name, int root) {
            this.type = type;
            this.name = name;
            this.root = root;
        }
    }

    /** What an attribute maps to. */
    enum Shape {
        BASIC,
        /** {@code @ManyToOne}. */
        MANY_TO_ONE,
        /** {@code @OneToOne} owning its foreign key. */
        ONE_TO_ONE,
        /** A {@code @OneToMany} that owns the relationship: no {@code mappedBy}. */
        ONE_TO_MANY,
        /** A {@code @ManyToMany} that owns its join table. */
        MANY_TO_MANY,
        /** An {@code @ElementCollection}. */
        COLLECTION,
        /** The inverse side of a relationship ({@code mappedBy}), which maps nothing. */
        INVERSE,
    }

    final Index index;

    final Naming naming;

    final Schema schema = new Schema();

    final List<MappedEntity> entities = new ArrayList<>();

    /** Entities by the index of the type that declares them. */
    final Map<Integer, Integer> byType = new HashMap<>();

    final Map<Integer, List<KeyColumn>> keys = new HashMap<>();

    final Set<Integer> resolving = new HashSet<>();

    private Mapper(Index index, Naming naming) {
        this.index = index;
        this.naming = naming;
    }

    static Schema map(Index index, Naming naming) {
        Mapper mapper = new Mapper(index, naming);
        mapper.discover();
        List<Mapped> mapped = new ArrayList<>();
        for (int entity = 0; entity < mapper.entities.size(); entity++) {
            Mapped table = Hierarchy.tables(mapper, entity);
            if (table != null) {
                mapped.add(table);
            }
        }
        for (Mapped item : mapped) {
            Columns.columns(mapper, item);
        }
        for (Mapped item : mapped) {
            Relations.relations(mapper, item);
        }
        return mapper.schema;
    }

    Span span(At at, int line) {
        return new Span(at.file(), line);
    }

    /** Where annotation names in {@code at}'s file are written, a type in scope at {@code at} taking a name first. */
    Jpa.Names names(At at) {
        return new Jpa.Names(index.unit(at.file()), name -> index.local(at, name));
    }

    /** A JPA annotation of a type declaration. */
    Annotation typeAnnotation(int type, String simple) {
        // A type's annotations are written in the scope enclosing it, not inside it.
        At at = index.around(type);
        List<Annotation> annotations = index.types.get(type).declaration().annotations();
        return Jpa.find(names(at), annotations, Jpa.Family.PERSISTENCE, simple, false);
    }

    /** An annotation of {@code family} among {@code annotations}, written at {@code at}. */
    Annotation annotation(At at, List<Annotation> annotations, Jpa.Family family, String simple, boolean parameter) {
        return Jpa.find(names(at), annotations, family, simple, parameter);
    }

    /** A JPA annotation on an attribute's field. */
    Annotation fieldAnnotation(Attr attr, String simple) {
        Field field = attr.field();
        return annotation(attr.at(), field.annotations(), Jpa.Family.PERSISTENCE, simple, field.parameter());
    }

    void unresolved(String message) {
        if (!schema.unresolved().contains(message)) {
            schema.unresolved().add(message);
        }
    }

    String path(int file) {
        return index.sources.get(file).path();
    }

    /** Every entity, then how they relate. */
    private void discover() {
        for (int type = 0; type < index.types.size(); type++) {
            Annotation annotation = typeAnnotation(type, "Entity");
            if (annotation == null) {
                continue;
            }
            String name = text(index.inside(type), annotation, "name");
            int entity = entities.size();
            String named = name != null ? name : index.types.get(type).declaration().name();
            entities.add(new MappedEntity(type, named, entity));
            byType.put(type, entity);
        }
        Hierarchy.relate(this);
    }

    // Annotation argument values, evaluated through the source index. An argument this reader can't evaluate, such as
    // a constant the scanned sources don't declare, is recorded in `metadata.unresolved` and reads as no value, so the
    // mapping falls back to JPA's default rather than to a wrong value.

    /** The value of an annotation's argument {@code name} written at {@code at}. */
    private Constant evaluate(At at, Annotation annotation, String name) {
        Expr expr = Jpa.arg(annotation, name);
        if (expr == null) {
            return null;
        }
        Constant value = index.value(at, expr);
        boolean evaluable = expr instanceof Expr.Name
                || expr instanceof Expr.Concatenation
                || expr instanceof Expr.NumberLiteral
                || expr instanceof Expr.Template;
        if (value == null && evaluable) {
            unresolved(path(at.file()) + ":" + annotation.line() + ": the value of " + name
                    + " isn't a constant this reader evaluates from the scanned sources");
        }
        return value;
    }

    /** A string argument; an empty one, JPA's default, reads as none. */
    String text(At at, Annotation annotation, String name) {
        Constant value = evaluate(at, annotation, name);
        return value instanceof Constant.StringValue text && !text.value().isEmpty() ? text.value() : null;
    }

    Long integer(At at, Annotation annotation, String name) {
        return evaluate(at, annotation, name) instanceof Constant.IntegerValue integer ? integer.value() : null;
    }

    Boolean flag(At at, Annotation annotation, String name) {
        return evaluate(at, annotation, name) instanceof Constant.BooleanValue bool ? bool.value() : null;
    }
}
