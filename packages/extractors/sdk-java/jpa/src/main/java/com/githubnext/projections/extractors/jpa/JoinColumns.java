package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Joins;
import com.githubnext.projections.extractors.jpa.Mapper.KeyColumn;
import com.githubnext.projections.extractors.jpa.JoinColumns.Join;
import java.util.ArrayList;
import java.util.List;

/**
 * Join columns: those a relationship declares ({@code @JoinColumn}, {@code @JoinColumns}, an
 * {@code @AssociationOverride}'s), or JPA's defaults, each with the key column it references.
 */
final class JoinColumns {
    /**
     * One join column: its name, the column it references and its type.
     *
     * @param name its physical name
     * @param references the column it references
     * @param type its type
     * @param nullable its declared {@code nullable}, or null
     * @param unique whether it is declared unique
     */
    record Join(String name, String references, String type, Boolean nullable, boolean unique) {}

    /** The {@code @JoinColumn}s an attribute declares, or an {@code @AssociationOverride} gives it. */
    static Joins joinAnnotations(Mapper m, Item item) {
        if (item.joins() != null) {
            return item.joins();
        }
        Attr attr = item.attr();
        List<Annotation> joins = new ArrayList<>();
        Annotation single = m.fieldAnnotation(attr, "JoinColumn");
        if (single != null) {
            joins.add(single);
        }
        Annotation list = m.fieldAnnotation(attr, "JoinColumns");
        if (list != null) {
            joins.addAll(Jpa.nested(Jpa.arg(list, "value")));
        }
        return new Joins(joins, attr.at());
    }

    /**
     * Join columns referencing {@code target}'s key: as {@code annotations} declare them, or JPA's default
     * {@code <prefix>_<referenced column>} for each key column.
     */
    static List<Join> joins(Mapper m, List<Annotation> annotations, At at, int target, String prefix) {
        List<KeyColumn> key = Identifiers.keyColumns(m, target);
        List<Join> joins = new ArrayList<>();
        if (annotations.isEmpty()) {
            for (KeyColumn column : key) {
                String name = m.naming.column(prefix + "_" + column.logical());
                joins.add(new Join(name, column.name(), column.type(), null, false));
            }
            return joins;
        }
        TableKey table = m.entities.get(target).table;
        for (int position = 0; position < annotations.size(); position++) {
            Annotation annotation = annotations.get(position);
            String named = m.text(at, annotation, "referencedColumnName");
            String referenced = named == null ? null : m.naming.column(named);
            KeyColumn column = null;
            if (referenced != null) {
                column = key.stream().filter(each -> each.name().equals(referenced)).findFirst().orElse(null);
            } else if (position < key.size()) {
                column = key.get(position);
            }
            String references;
            if (referenced != null) {
                references = referenced;
            } else {
                references = column != null ? column.name() : "";
            }
            String logical = column != null ? column.logical() : references;
            String declared = m.text(at, annotation, "name");
            String name = declared != null ? declared : prefix + "_" + logical;
            String type = column != null ? column.type() : columnType(m, table, references);
            joins.add(new Join(
                    m.naming.column(name),
                    references,
                    type != null ? type : "unknown",
                    m.flag(at, annotation, "nullable"),
                    Boolean.TRUE.equals(m.flag(at, annotation, "unique"))));
        }
        return joins;
    }

    static String columnType(Mapper m, TableKey table, String name) {
        Table found = table == null ? null : m.schema.table(table);
        Column column = found == null ? null : found.column(name);
        return column == null ? null : column.type();
    }

    /** The join columns of a relationship attribute referencing {@code target}. */
    static List<Join> itemJoins(Mapper m, Item item, int target) {
        Joins joins = joinAnnotations(m, item);
        return joins(m, joins.annotations(), joins.at(), target, item.attr().field().name());
    }
}
