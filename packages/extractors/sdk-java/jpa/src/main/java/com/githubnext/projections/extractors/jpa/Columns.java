package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Mapped;
import com.githubnext.projections.extractors.jpa.Mapper.Placed;
import com.githubnext.projections.extractors.jpa.Mapper.Shape;
import java.util.List;

/**
 * The first pass's columns: basic attributes' names, types, nullability, lengths, generation and enums; then each
 * entity's keys ({@link Keys}).
 */
final class Columns {
    private static final List<String> JAVA_PRIMITIVES =
            List.of("boolean", "byte", "char", "short", "int", "long", "float", "double");

    /** Kotlin's types that compile to JVM primitives when they aren't nullable. */
    private static final List<String> KOTLIN_PRIMITIVES =
            List.of("Boolean", "Byte", "Char", "Short", "Int", "Long", "Float", "Double");

    /** A string column's length unless it declares one. */
    private static final long STRING_LENGTH = 255;

    private Columns() {}

    /** Whether a field of this type can't hold null: a JVM primitive. */
    static boolean primitive(TypeRef type, boolean kotlin) {
        boolean plain = type.array() == 0 && type.args().isEmpty() && type.path().size() == 1;
        if (kotlin) {
            // `kotlin.Int` is `Int`.
            boolean qualified = type.array() == 0
                    && type.args().isEmpty()
                    && type.path().size() == 2
                    && type.path().get(0).equals("kotlin");
            return (plain || qualified) && !type.nullable() && KOTLIN_PRIMITIVES.contains(type.simple());
        }
        return plain && JAVA_PRIMITIVES.contains(type.simple());
    }

    static boolean string(TypeRef type) {
        String name = String.join(".", type.path());
        return type.array() == 0
                && type.args().isEmpty()
                && (name.equals("String") || name.equals("java.lang.String") || name.equals("kotlin.String"));
    }

    /** An item's {@code @Column}, its override's or its own, with where it is written. */
    static Placed columnAnnotation(Mapper m, Item item) {
        return item.column() != null
                ? item.column()
                : new Placed(m.fieldAnnotation(item.attr(), "Column"), item.attr().at());
    }

    /** A column storing an enum: its storage, and the enum when the sources declare it. */
    static void enumerate(Mapper m, Item item, TypeRef type, Column column) {
        Attr attr = item.attr();
        Annotation enumerated = m.fieldAnnotation(attr, "Enumerated");
        String storage = null;
        if (enumerated != null) {
            String declared = Jpa.constant(Jpa.arg(enumerated, "value"));
            storage = declared != null ? declared : "ORDINAL";
        }
        boolean converted = m.fieldAnnotation(attr, "Convert") != null;
        int found = m.index.resolve(attr.at(), type.path());
        if (found >= 0 && m.index.types.get(found).declaration().kind() == TypeKind.ENUM && !converted) {
            Index.Declared declared = m.index.types.get(found);
            Span span = m.span(m.index.inside(found), declared.declaration().line());
            m.schema.enums().putIfAbsent(
                    declared.qualified(),
                    new Enumeration(declared.declaration().name(), declared.declaration().constants(), span));
            column.enumeration(declared.qualified());
            column.enumerated(storage != null ? storage : "ORDINAL");
        } else {
            column.enumerated(storage);
        }
    }

    /** A basic attribute's column, and whether {@code @Column(unique)} makes it unique. */
    private record Basic(Column column, boolean unique) {}

    /** The column of a basic attribute of type {@code type}, and whether {@code @Column(unique)} makes it unique. */
    static Basic basic(Mapper m, Item item, TypeRef type, boolean forced) {
        Attr attr = item.attr();
        Placed placed = columnAnnotation(m, item);
        Annotation annotation = placed.annotation();
        At at = placed.at();
        String logical = Attributes.logical(m, item);
        Column column = new Column(m.naming.column(logical), type.display(), m.span(attr.at(), attr.field().line()));
        boolean kotlin = m.index.unit(attr.at().file()).kotlin();
        Annotation basic = m.fieldAnnotation(attr, "Basic");
        Boolean optional = m.flag(attr.at(), basic, "optional");
        Boolean declared = m.flag(at, annotation, "nullable");
        boolean required = item.id()
                || primitive(type, kotlin)
                || Boolean.FALSE.equals(declared)
                || Boolean.FALSE.equals(optional)
                || Attributes.notNull(m, attr);
        column.nullable((forced && !item.id()) || !required);
        column.precision(positive(m.integer(at, annotation, "precision")));
        column.scale(positive(m.integer(at, annotation, "scale")));
        column.definition(m.text(at, annotation, "columnDefinition"));
        column.lob(m.fieldAnnotation(attr, "Lob") != null);
        enumerate(m, item, type, column);
        // The length of a string, an enum stored by name or an array, unless a definition or large object type
        // replaces it; a string's is 255 unless declared.
        boolean sized = string(type) || type.array() > 0 || "STRING".equals(column.enumerated());
        if (sized && column.definition() == null && !column.lob()) {
            Long length = m.integer(at, annotation, "length");
            column.length(length != null ? length : (string(type) ? Long.valueOf(STRING_LENGTH) : null));
        }
        Annotation generated = m.fieldAnnotation(attr, "GeneratedValue");
        if (generated != null) {
            String strategy = Jpa.constant(Jpa.arg(generated, "strategy"));
            column.generated(strategy != null ? strategy : "AUTO");
        }
        column.version(m.fieldAnnotation(attr, "Version") != null);
        Annotation defaulted =
                m.annotation(attr.at(), attr.field().annotations(), Jpa.Family.HIBERNATE, "ColumnDefault", false);
        column.defaultValue(m.text(attr.at(), defaulted, "value"));
        return new Basic(column, Boolean.TRUE.equals(m.flag(at, annotation, "unique")));
    }

    static Long positive(Long value) {
        return value != null && value > 0 ? value : null;
    }

    /** Adds a basic attribute's column (and its unique key) to {@code table}; its name. */
    static String addBasic(Mapper m, TableKey table, Item item, TypeRef type, boolean forced) {
        Basic basic = basic(m, item, type, forced);
        Column column = basic.column();
        String name = column.name();
        Span span = column.span();
        Table owner = m.schema.table(table);
        if (owner != null) {
            owner.add(column);
            if (basic.unique()) {
                owner.addKey(new Key(KeyKind.UNIQUE, null, List.of(name), null, false, span));
            }
        }
        return name;
    }

    /** The first pass: an entity's basic columns, primary key, discriminator and declared keys. */
    static void columns(Mapper m, Mapped mapped) {
        for (Item item : mapped.items()) {
            if (Identifiers.shape(m, item.attr()) == Shape.BASIC && !Attributes.refersToEntity(m, item)) {
                addBasic(m, mapped.table(), item, item.attr().field().type(), mapped.nullable());
            }
        }
        Keys.primaryKey(m, mapped);
        Keys.discriminator(m, mapped);
        int type = m.entities.get(mapped.entity()).type;
        At at = m.index.inside(type);
        Span span = m.span(at, m.index.types.get(type).declaration().line());
        Annotation table = m.typeAnnotation(type, "Table");
        Keys.declaredKeys(m, mapped.table(), at, table, span);
    }
}
