package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Mapper.Attr;
import com.githubnext.projections.extractors.jpa.Mapper.Item;
import com.githubnext.projections.extractors.jpa.Mapper.Joins;
import com.githubnext.projections.extractors.jpa.Mapper.Overrides;
import com.githubnext.projections.extractors.jpa.Mapper.Placed;
import java.util.ArrayList;
import java.util.List;

/**
 * An entity's persistent attributes, with embedded objects flattened into the attributes they hold, and the overrides
 * ({@code @AttributeOverride}, {@code @AssociationOverride}) that rename their columns.
 */
final class Attributes {
    private Attributes() {}

    /** How deeply embedded objects may nest before flattening stops. */
    private static final int DEPTH = 8;

    /** What {@link #embedding} answers for an embedded type the scanned sources don't declare. */
    private static final int MISSING = -1;

    /** What {@link #embedding} answers for an attribute that embeds nothing. */
    private static final int NOT_EMBEDDED = -2;


    /** Whether JPA maps a field: it isn't static, transient, a constant or computed. */
    private static boolean persistent(Mapper m, Attr attr) {
        Field field = attr.field();
        Unit unit = m.index.unit(attr.at().file());
        boolean skipped = field.hasModifier("static")
                || field.hasModifier("transient")
                || field.hasModifier("const")
                // JPA's `@Transient`, or Kotlin's, which makes the field transient; either must reach the field.
                || m.fieldAnnotation(attr, "Transient") != null
                || field.annotations().stream().anyMatch(annotation -> Jpa.kotlinTransient(unit, annotation))
                || m.annotation(attr.at(), field.annotations(), Jpa.Family.HIBERNATE, "Formula", false) != null;
        return field.type() != null && !skipped;
    }

    /** The {@code @AttributeOverride}s and {@code @AssociationOverride}s among {@code annotations}. */
    static Overrides overrides(Mapper m, At at, List<Annotation> annotations, boolean parameter) {
        Jpa.Names names = m.names(at);
        Overrides overrides = new Overrides();
        List<Annotation> attributes =
                overriding(names, annotations, "AttributeOverride", "AttributeOverrides", parameter);
        for (Annotation annotation : attributes) {
            List<Annotation> columns = Jpa.nested(Jpa.arg(annotation, "column"));
            String name = m.text(at, annotation, "name");
            if (name != null && !columns.isEmpty()) {
                overrides.columns.put(name, new Placed(columns.get(0), at));
            }
        }
        List<Annotation> associations =
                overriding(names, annotations, "AssociationOverride", "AssociationOverrides", parameter);
        for (Annotation annotation : associations) {
            List<Annotation> joins = Jpa.nested(Jpa.arg(annotation, "joinColumns"));
            String name = m.text(at, annotation, "name");
            if (name != null) {
                overrides.joins.put(name, new Joins(joins, at));
            }
        }
        return overrides;
    }

    /** The annotations {@code simple} among {@code annotations}, then those its container {@code plural} holds. */
    private static List<Annotation> overriding(
            Jpa.Names names, List<Annotation> annotations, String simple, String plural, boolean parameter) {
        List<Annotation> found = new ArrayList<>();
        for (Annotation annotation : annotations) {
            if (names.is(annotation.name(), Jpa.Family.PERSISTENCE, simple)) {
                found.add(annotation);
            }
        }
        Annotation list = Jpa.find(names, annotations, Jpa.Family.PERSISTENCE, plural, parameter);
        if (list != null) {
            found.addAll(Jpa.nested(Jpa.arg(list, "value")));
        }
        return found;
    }

    /**
     * The embeddable type an attribute embeds: its index; {@link #MISSING} when the sources don't declare it, which is
     * recorded; {@link #NOT_EMBEDDED} when it embeds none.
     */
    private static int embedding(Mapper m, Attr attr) {
        boolean explicit = m.fieldAnnotation(attr, "Embedded") != null || m.fieldAnnotation(attr, "EmbeddedId") != null;
        int type = m.index.resolve(attr.at(), attr.field().type().path());
        if (type >= 0 && (explicit || m.typeAnnotation(type, "Embeddable") != null)) {
            return type;
        } else if (type < 0 && explicit) {
            m.unresolved(m.path(attr.at().file()) + ":" + attr.field().line() + ": " + attr.field().name()
                    + " embeds a type the scanned sources don't declare");
            return MISSING;
        } else {
            return NOT_EMBEDDED;
        }
    }

    /** The persistent attributes among {@code attributes}, embedded objects flattened. */
    static List<Item> expand(Mapper m, List<Attr> attributes, Overrides overrides, boolean id, int depth) {
        List<Item> items = new ArrayList<>();
        List<Attr> persistent = new ArrayList<>();
        for (Attr attr : attributes) {
            if (persistent(m, attr)) {
                persistent.add(attr);
            }
        }
        for (Attr attr : persistent) {
            boolean isId = id || m.fieldAnnotation(attr, "Id") != null || m.fieldAnnotation(attr, "EmbeddedId") != null;
            int embedded = embedding(m, attr);
            if (embedded >= 0 && depth < DEPTH) {
                Overrides own = overrides(m, attr.at(), attr.field().annotations(), attr.field().parameter());
                Overrides merged = overrides.within(attr.field().name(), own);
                items.addAll(expand(m, Hierarchy.ownAttributes(m, embedded), merged, isId, depth + 1));
            } else if (embedded == NOT_EMBEDDED) {
                String name = attr.field().name();
                items.add(new Item(attr, overrides.columns.get(name), overrides.joins.get(name), isId));
            }
        }
        return items;
    }

    /** The logical name of a basic attribute's column: its {@code @Column} name, or the attribute's. */
    static String logical(Mapper m, Item item) {
        Placed column = item.column() != null
                ? item.column()
                : new Placed(m.fieldAnnotation(item.attr(), "Column"), item.attr().at());
        String name = m.text(column.at(), column.annotation(), "name");
        return name != null ? name : item.attr().field().name();
    }

    /** Whether Bean Validation's {@code @NotNull} on the field makes an attribute's columns required. */
    static boolean notNull(Mapper m, Attr attr) {
        Field field = attr.field();
        Annotation notNull =
                m.annotation(attr.at(), field.annotations(), Jpa.Family.VALIDATION, "NotNull", field.parameter());
        return notNull != null;
    }

    /** Whether a basic attribute refers to entities without a relationship annotation, which maps no column. */
    static boolean refersToEntity(Mapper m, Item item) {
        TypeRef type = item.attr().field().type();
        if (type == null) {
            return true;
        }
        TypeRef element = type.args().isEmpty() ? type : type.args().get(type.args().size() - 1);
        int found = m.index.resolve(item.attr().at(), element.path());
        return found >= 0 && m.byType.containsKey(found);
    }
}
