package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Joins;
import com.githubnext.projections.extractors.jpa.JoinColumns.Join;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/**
 * Foreign key constraints: their columns, and what {@code @ForeignKey} declares of them, a name or that the database
 * has none ({@code ConstraintMode.NO_CONSTRAINT}).
 */
final class ForeignKeys {
    private ForeignKeys() {}
    /**
     * What a {@code @ForeignKey} declares of a foreign key.
     *
     * @param name the constraint's name, or null
     * @param omitted {@code ConstraintMode.NO_CONSTRAINT}: the join columns exist, the constraint doesn't
     */
    record Declared(String name, boolean omitted) {}


    /** What a {@code @ForeignKey} written at {@code at} declares; none declares a constraint named by the database. */
    static Declared declaredForeignKey(Mapper m, At at, Annotation foreign) {
        boolean omitted = "NO_CONSTRAINT".equals(Jpa.constant(Jpa.arg(foreign, "value")));
        return new Declared(m.text(at, foreign, "name"), omitted);
    }

    /**
     * The {@code foreignKey} of an annotation: {@code @JoinColumn}, {@code @JoinTable}, {@code @CollectionTable} and
     * the like.
     */
    static Declared foreignKeyOf(Mapper m, At at, Annotation annotation, String argument) {
        List<Annotation> foreign = Jpa.nested(Jpa.arg(annotation, argument));
        return declaredForeignKey(m, at, foreign.isEmpty() ? null : foreign.get(0));
    }

    /**
     * The foreign key a relationship's join columns declare: the first {@code @JoinColumn}'s, else
     * {@code @JoinColumns}'.
     */
    static Declared itemForeignKey(Mapper m, Item item) {
        Mapper.Joins joins = JoinColumns.joinAnnotations(m, item);
        Annotation first = joins.annotations().isEmpty() ? null : joins.annotations().get(0);
        if (first != null && Jpa.arg(first, "foreignKey") != null) {
            return foreignKeyOf(m, joins.at(), first, "foreignKey");
        }
        Annotation list = m.fieldAnnotation(item.attr(), "JoinColumns");
        return foreignKeyOf(m, item.attr().at(), list, "foreignKey");
    }

    /** Adds join columns to {@code table}, with their foreign key to {@code target} unless it is declared omitted. */
    static void foreignKey(
            Mapper m,
            TableKey table,
            List<Join> joins,
            TableKey target,
            Declared declared,
            Attr attr,
            Predicate<Join> nullable) {
        Span span = m.span(attr.at(), attr.field().line());
        Annotation onDelete =
                m.annotation(attr.at(), attr.field().annotations(), Jpa.Family.HIBERNATE, "OnDelete", false);
        String action = onDelete == null ? null : Jpa.constant(Jpa.arg(onDelete, "action"));
        Table owner = m.schema.table(table);
        if (owner == null) {
            return;
        }
        List<String> columns = new ArrayList<>();
        List<String> references = new ArrayList<>();
        for (Join join : joins) {
            owner.add(new Column(join.name(), join.type(), span).nullable(nullable.test(join)));
            if (join.unique()) {
                owner.addKey(new Key(KeyKind.UNIQUE, null, List.of(join.name()), null, false, span));
            }
            columns.add(join.name());
            references.add(join.references());
        }
        if (declared.omitted()) {
            return;
        }
        owner.foreign().add(new Foreign(columns, target, references, declared.name(), action, span));
    }
}
