package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.KeyColumn;
import com.githubnext.projections.extractors.jpa.Mapper.Mapped;
import com.githubnext.projections.extractors.jpa.Mapper.MappedEntity;
import com.githubnext.projections.extractors.jpa.Mapper.Strategy;
import java.util.ArrayList;
import java.util.List;

/**
 * Keys: primary keys, a joined subclass's key and foreign key to its parent, the discriminator column, and the indexes
 * and unique constraints {@code @Table}, {@code @JoinTable} and {@code @CollectionTable} declare.
 */
final class Keys {
    private Keys() {}
    /** A string discriminator column's length unless it declares one. */
    private static final long DISCRIMINATOR_LENGTH = 31;


    /**
     * The table's primary key; a joined subclass's table also gets its key columns and their foreign key to its
     * parent's table.
     */
    static void primaryKey(Mapper m, Mapped mapped) {
        MappedEntity entity = m.entities.get(mapped.entity());
        List<KeyColumn> key = Identifiers.keyColumns(m, mapped.entity());
        At at = m.index.inside(entity.type);
        Span span = m.span(at, m.index.types.get(entity.type).declaration().line());
        int parent = entity.strategy == Strategy.JOINED ? entity.parent : -1;
        TableKey parentTable = parent >= 0 ? m.entities.get(parent).table : null;
        List<String> references = new ArrayList<>();
        if (parent >= 0) {
            Identifiers.keyColumns(m, parent).forEach(column -> references.add(column.name()));
        }
        // A `@PrimaryKeyJoinColumn`'s `@ForeignKey`, else its `@PrimaryKeyJoinColumns` container's.
        Annotation join = m.typeAnnotation(entity.type, "PrimaryKeyJoinColumn");
        if (join == null || Jpa.arg(join, "foreignKey") == null) {
            join = m.typeAnnotation(entity.type, "PrimaryKeyJoinColumns");
        }
        ForeignKeys.Declared declared = ForeignKeys.foreignKeyOf(m, at, join, "foreignKey");
        Table table = m.schema.table(mapped.table());
        if (table == null) {
            return;
        }
        List<String> names = new ArrayList<>();
        key.forEach(column -> names.add(column.name()));
        if (parentTable != null) {
            for (KeyColumn column : key) {
                table.add(new Column(column.name(), column.type(), span).nullable(false));
            }
            if (!declared.omitted()) {
                table.foreign().add(new Foreign(names, parentTable, references, declared.name(), null, span));
            }
        }
        if (!key.isEmpty()) {
            table.addKey(new Key(KeyKind.PRIMARY, null, names, null, false, span));
        }
    }

    /**
     * The discriminator column of a single-table hierarchy with subclasses, or one {@code @DiscriminatorColumn}
     * declares.
     */
    static void discriminator(Mapper m, Mapped mapped) {
        MappedEntity entity = m.entities.get(mapped.entity());
        Annotation annotation = m.typeAnnotation(entity.type, "DiscriminatorColumn");
        boolean needed = entity.root == mapped.entity()
                && (annotation != null || (entity.strategy == Strategy.SINGLE_TABLE && entity.extended));
        if (!needed || entity.strategy == Strategy.TABLE_PER_CLASS) {
            return;
        }
        At at = m.index.inside(entity.type);
        String named = m.text(at, annotation, "name");
        String name = named != null ? named : "DTYPE";
        String kind = Jpa.constant(Jpa.arg(annotation, "discriminatorType"));
        String type;
        if ("INTEGER".equals(kind)) {
            type = "Integer";
        } else if ("CHAR".equals(kind)) {
            type = "Character";
        } else {
            type = "String";
        }
        Span span = m.span(at, m.index.types.get(entity.type).declaration().line());
        Column column = new Column(m.naming.column(name), type, span)
                .nullable(false)
                .discriminator(true);
        if (type.equals("String")) {
            Long length = m.integer(at, annotation, "length");
            column.length(length != null ? length : DISCRIMINATOR_LENGTH);
        }
        Table table = m.schema.table(mapped.table());
        if (table != null) {
            table.add(column);
        }
    }

    /** An {@code @Index}'s columns and their orders: {@code columnList = "last_name, first_name DESC"}. */
    static Key columnList(Mapper m, String list, KeyKind kind, String name, Span span) {
        List<String> columns = new ArrayList<>();
        List<String> orders = new ArrayList<>();
        for (String piece : list.split(",", -1)) {
            String part = Text.trim(piece);
            if (part.isEmpty()) {
                continue;
            }
            List<String> words = Text.words(part);
            columns.add(m.naming.column(words.isEmpty() ? "" : words.get(0)));
            orders.add(words.size() > 1 ? Text.lowercase(words.get(1)) : "asc");
        }
        boolean ordered = orders.stream().anyMatch(order -> !order.equals("asc"));
        return new Key(kind, name, columns, ordered ? orders : null, true, span);
    }

    /**
     * The {@code indexes} and {@code uniqueConstraints} an annotation ({@code @Table}, {@code @JoinTable},
     * {@code @CollectionTable}) declares.
     */
    static void declaredKeys(Mapper m, TableKey table, At at, Annotation annotation, Span span) {
        if (annotation == null) {
            return;
        }
        List<Key> keys = new ArrayList<>();
        for (Annotation index : Jpa.nested(Jpa.arg(annotation, "indexes"))) {
            String listed = m.text(at, index, "columnList");
            String list = listed != null ? listed : "";
            boolean unique = Boolean.TRUE.equals(m.flag(at, index, "unique"));
            KeyKind kind = unique ? KeyKind.UNIQUE : KeyKind.INDEX;
            String name = m.text(at, index, "name");
            keys.add(columnList(m, list, kind, name, span));
        }
        for (Annotation constraint : Jpa.nested(Jpa.arg(annotation, "uniqueConstraints"))) {
            List<String> names = new ArrayList<>();
            for (Expr expr : Jpa.items(Jpa.arg(constraint, "columnNames"))) {
                String name = m.index.text(at, expr);
                if (name != null) {
                    names.add(m.naming.column(name));
                }
            }
            String name = m.text(at, constraint, "name");
            keys.add(new Key(KeyKind.UNIQUE, name, names, null, false, span));
        }
        Table owner = m.schema.table(table);
        if (owner != null) {
            for (Key key : keys) {
                if (!key.columns().isEmpty()) {
                    owner.addKey(key);
                }
            }
        }
    }
}
