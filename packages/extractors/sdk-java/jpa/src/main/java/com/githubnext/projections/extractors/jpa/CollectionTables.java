package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Mapped;
import com.githubnext.projections.extractors.jpa.Mapper.Shape;
import com.githubnext.projections.extractors.jpa.JoinColumns.Join;
import java.util.ArrayList;
import java.util.List;

/**
 * {@code @ElementCollection} collection tables: a foreign key to the owner, and the element's column, or an embeddable
 * element's columns.
 */
final class CollectionTables {
    /**
     * An {@code @ElementCollection}'s collection table: a foreign key to the owner, and the element's column, or an
     * embeddable element's columns.
     */
    static void elementCollection(Mapper m, Mapped mapped, Item item) {
        Attr attr = item.attr();
        Annotation annotation = m.fieldAnnotation(attr, "CollectionTable");
        String owner = m.entities.get(mapped.entity()).name;
        String named = m.text(attr.at(), annotation, "name");
        String name = named != null ? named : owner + "_" + attr.field().name();
        TableKey key = new TableKey(Hierarchy.namespace(m, attr.at(), annotation), m.naming.table(name));
        Span span = m.span(attr.at(), attr.field().line());
        m.schema.ensure(key, Origin.COLLECTION_TABLE, span);
        List<Annotation> declared = Jpa.nested(Jpa.arg(annotation, "joinColumns"));
        List<Join> joins = JoinColumns.joins(m, declared, attr.at(), mapped.entity(), owner);
        ForeignKeys.Declared foreign = ForeignKeys.foreignKeyOf(m, attr.at(), annotation, "foreignKey");
        ForeignKeys.foreignKey(m, key, joins, mapped.table(), foreign, attr, join -> false);
        elementColumns(m, key, item, joins);
        Keys.declaredKeys(m, key, attr.at(), annotation, span);
    }

    /**
     * An element collection's element columns in its table {@code key}: the element's, keyed with the join columns for
     * a
     * set, or an embeddable element's, whose relationships map join columns there too.
     */
    static void elementColumns(Mapper m, TableKey key, Item item, List<Join> joins) {
        Attr attr = item.attr();
        TypeRef element = elementType(m, attr);
        if (element == null) {
            return;
        }
        int embeddable = m.index.resolve(attr.at(), element.path());
        if (embeddable >= 0 && m.typeAnnotation(embeddable, "Embeddable") != null) {
            Mapper.Overrides overrides =
                    Attributes.overrides(m, attr.at(), attr.field().annotations(), attr.field().parameter());
            List<Attr> attributes = Hierarchy.ownAttributes(m, embeddable);
            Table table = m.schema.table(key);
            int before = table == null ? 0 : table.columns().size();
            for (Item inner : Attributes.expand(m, attributes, overrides, false, 1)) {
                elementAttribute(m, key, inner);
            }
            if (Relations.isSet(attr)) {
                embeddableSetKey(m, key, joins, before, attr);
            }
            return;
        }
        String column = Columns.addBasic(m, key, item, element, false);
        if (Relations.isSet(attr)) {
            Table table = m.schema.table(key);
            if (table != null) {
                for (Column each : table.columns()) {
                    if (each.name().equals(column)) {
                        each.nullable(false);
                    }
                }
            }
            Relations.key(m, key, KeyKind.PRIMARY, Relations.concat(Relations.names(joins), List.of(column)), attr);
        }
    }

    /**
     * An element collection's element type: {@code @ElementCollection(targetClass)}, else the collection's element type
     * argument (a map's value type).
     */
    static TypeRef elementType(Mapper m, Attr attr) {
        TypeRef type = attr.field().type();
        if (type == null) {
            return null;
        }
        Annotation collection = m.fieldAnnotation(attr, "ElementCollection");
        List<String> target = Jpa.classLiteral(Jpa.arg(collection, "targetClass"));
        if (target != null) {
            return new TypeRef(new ArrayList<>(target), new ArrayList<>(), 0, false);
        }
        return type.args().isEmpty() ? type : type.args().get(type.args().size() - 1);
    }

    /**
     * A set of embeddables' key, as Hibernate gives one: the owner's join columns and every element column (those added
     * after the first {@code before}), when none accepts null.
     */
    static void embeddableSetKey(Mapper m, TableKey key, List<Join> joins, int before, Attr attr) {
        Table table = m.schema.table(key);
        if (table == null) {
            return;
        }
        int size = table.columns().size();
        List<Column> elements = table.columns().subList(Math.min(before, size), size);
        if (elements.isEmpty() || elements.stream().anyMatch(Column::nullable)) {
            return;
        }
        List<String> columns = Relations.names(joins);
        elements.forEach(column -> columns.add(column.name()));
        Relations.key(m, key, KeyKind.PRIMARY, columns, attr);
    }

    /** One attribute of an embeddable collection element, in the collection table {@code key}. */
    static void elementAttribute(Mapper m, TableKey key, Item inner) {
        Shape shape = Identifiers.shape(m, inner.attr());
        if (shape == Shape.BASIC && !Attributes.refersToEntity(m, inner)) {
            Columns.addBasic(m, key, inner, inner.attr().field().type(), false);
        } else if (shape == Shape.MANY_TO_ONE || shape == Shape.ONE_TO_ONE) {
            Relations.owning(m, key, false, inner, shape == Shape.ONE_TO_ONE);
        } else if (shape == Shape.ONE_TO_MANY || shape == Shape.MANY_TO_MANY || shape == Shape.COLLECTION) {
            Field field = inner.attr().field();
            m.unresolved(m.path(inner.attr().at().file()) + ":" + field.line() + ": " + field.name()
                    + " is a collection inside an element collection's embeddable, which isn't mapped");
        }
    }
}
