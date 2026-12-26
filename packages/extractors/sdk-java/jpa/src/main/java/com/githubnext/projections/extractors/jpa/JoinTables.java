package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Mapped;
import com.githubnext.projections.extractors.jpa.JoinColumns.Join;
import java.util.List;

/**
 * Join tables, for {@code @ManyToMany} and unidirectional {@code @OneToMany}, and a {@code @OneToMany}'s join column in
 * the target's table.
 */
final class JoinTables {
    /**
     * The name of {@code target}'s attribute that is the inverse side of {@code owner}'s relationship {@code name}: one
     * mapped by {@code name} whose own target is {@code owner} or an entity it extends; null when none is.
     */
    static String inverse(Mapper m, int target, int owner, String name) {
        List<Integer> owners = Hierarchy.ancestors(m, owner);
        owners.add(owner);
        for (Attr attr : Hierarchy.ownAttributes(m, m.entities.get(target).type)) {
            Annotation relationship = m.fieldAnnotation(attr, "ManyToMany");
            if (relationship == null) {
                relationship = m.fieldAnnotation(attr, "OneToMany");
            }
            Expr expr = Jpa.arg(relationship, "mappedBy");
            String mappedBy = expr == null ? null : m.index.text(attr.at(), expr);
            if (mappedBy == null) {
                continue;
            }
            Relations.Target back = Relations.targetOf(m, attr);
            boolean refers = back != null && back.entity() >= 0 && owners.contains(back.entity());
            if (mappedBy.equals(name) && refers) {
                return attr.field().name();
            }
        }
        return null;
    }

    /**
     * A {@code @OneToMany} without {@code mappedBy}: a join column in the target's table when it declares one, else a
     * join table.
     */
    static void oneToMany(Mapper m, Mapped mapped, Item item) {
        Attr attr = item.attr();
        int target = Relations.target(m, attr);
        if (target < 0) {
            return;
        }
        boolean declared =
                m.fieldAnnotation(attr, "JoinColumn") != null || m.fieldAnnotation(attr, "JoinColumns") != null;
        if (!declared && item.joins() == null) {
            joinTable(m, mapped, item, target, true);
            return;
        }
        TableKey targetTable = m.entities.get(target).table;
        if (targetTable == null) {
            return;
        }
        List<Join> joins = JoinColumns.itemJoins(m, item, mapped.entity());
        ForeignKeys.Declared foreign = ForeignKeys.itemForeignKey(m, item);
        ForeignKeys.foreignKey(
                m, targetTable, joins, mapped.table(), foreign, attr, join -> !Boolean.FALSE.equals(join.nullable()));
    }

    /** A join table with foreign keys to the owner's table and the target's. */
    static void joinTable(Mapper m, Mapped mapped, Item item, int target, boolean oneToMany) {
        Attr attr = item.attr();
        TableKey targetTable = m.entities.get(target).table;
        if (targetTable == null) {
            return;
        }
        Annotation annotation = m.fieldAnnotation(attr, "JoinTable");
        String implicit = m.naming.joinTable(mapped.table().name(), attr.field().name(), targetTable.name());
        String named = m.text(attr.at(), annotation, "name");
        String name = named == null ? null : m.naming.table(named);
        TableKey key = new TableKey(Hierarchy.namespace(m, attr.at(), annotation), name != null ? name : implicit);
        Span span = m.span(attr.at(), attr.field().line());
        m.schema.ensure(key, Origin.JOIN_TABLE, span);
        String owner = m.entities.get(mapped.entity()).name;
        String inverse = inverse(m, target, mapped.entity(), attr.field().name());
        String prefix = inverse != null ? inverse : owner;
        List<Annotation> owning = Jpa.nested(Jpa.arg(annotation, "joinColumns"));
        List<Join> ownerJoins = JoinColumns.joins(m, owning, attr.at(), mapped.entity(), prefix);
        List<Annotation> inverted = Jpa.nested(Jpa.arg(annotation, "inverseJoinColumns"));
        List<Join> inverseJoins = JoinColumns.joins(m, inverted, attr.at(), target, attr.field().name());
        ForeignKeys.Declared ownerKey = ForeignKeys.foreignKeyOf(m, attr.at(), annotation, "foreignKey");
        ForeignKeys.Declared inverseKey = ForeignKeys.foreignKeyOf(m, attr.at(), annotation, "inverseForeignKey");
        ForeignKeys.foreignKey(m, key, ownerJoins, mapped.table(), ownerKey, attr, join -> false);
        ForeignKeys.foreignKey(m, key, inverseJoins, targetTable, inverseKey, attr, join -> false);
        if (Relations.isSet(attr)) {
            List<String> columns = Relations.concat(Relations.names(ownerJoins), Relations.names(inverseJoins));
            Relations.key(m, key, KeyKind.PRIMARY, columns, attr);
        }
        if (oneToMany) {
            Relations.key(m, key, KeyKind.UNIQUE, Relations.names(inverseJoins), attr);
        }
        Keys.declaredKeys(m, key, attr.at(), annotation, span);
    }
}
