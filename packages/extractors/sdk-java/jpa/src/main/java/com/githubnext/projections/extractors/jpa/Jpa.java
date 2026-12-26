package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

/**
 * Which annotations are JPA's: those of {@code javax.persistence} or {@code jakarta.persistence}, written qualified or
 * imported (one by one, with a wildcard, or under a Kotlin alias). Hibernate's and Bean Validation's few that shape the
 * schema are recognized the same way. An {@code @Entity} from anywhere else, such as another data store's, isn't read.
 */
final class Jpa {
    /** A family of annotation packages. */
    enum Family {
        PERSISTENCE,
        HIBERNATE,
        VALIDATION,
    }

    /** {@code jakarta.persistence}'s (and {@code javax.persistence}'s) annotation types. */
    private static final Set<String> PERSISTENCE = Set.of(
            "Access", "AssociationOverride", "AssociationOverrides", "AttributeOverride", "AttributeOverrides", "Basic",
            "Cacheable", "CheckConstraint", "CollectionTable", "Column", "ColumnResult", "ConstructorResult", "Convert",
            "Converter", "Converts", "DiscriminatorColumn", "DiscriminatorValue", "ElementCollection", "Embeddable",
            "Embedded", "EmbeddedId", "Entity", "EntityListeners", "EntityResult", "Enumerated", "EnumeratedValue",
            "ExcludeDefaultListeners", "ExcludeSuperclassListeners", "FieldResult", "ForeignKey", "GeneratedValue",
            "Id", "IdClass", "Index", "Inheritance", "JoinColumn", "JoinColumns", "JoinTable", "Lob", "ManyToMany",
            "ManyToOne", "MapKey", "MapKeyClass", "MapKeyColumn", "MapKeyEnumerated", "MapKeyJoinColumn",
            "MapKeyJoinColumns", "MapKeyTemporal", "MappedSuperclass", "MapsId", "NamedAttributeNode",
            "NamedEntityGraph", "NamedEntityGraphs", "NamedNativeQueries", "NamedNativeQuery", "NamedQueries",
            "NamedQuery", "NamedStoredProcedureQueries", "NamedStoredProcedureQuery", "NamedSubgraph", "OneToMany",
            "OneToOne", "OrderBy", "OrderColumn", "PersistenceContext", "PersistenceContexts", "PersistenceProperty",
            "PersistenceUnit", "PersistenceUnits", "PostLoad", "PostPersist", "PostRemove", "PostUpdate", "PrePersist",
            "PreRemove", "PreUpdate", "PrimaryKeyJoinColumn", "PrimaryKeyJoinColumns", "QueryHint", "SecondaryTable",
            "SecondaryTables", "SequenceGenerator", "SequenceGenerators", "SqlResultSetMapping", "SqlResultSetMappings",
            "StoredProcedureParameter", "Table", "TableGenerator", "TableGenerators", "Temporal", "Transient",
            "UniqueConstraint", "Version");

    /** The {@code org.hibernate.annotations} types the mapping reads. */
    private static final Set<String> HIBERNATE = Set.of("ColumnDefault", "Formula", "OnDelete");

    /** The Bean Validation constraints the mapping reads. */
    private static final Set<String> VALIDATION = Set.of("NotNull");

    private Jpa() {}

    private static Family family(String packageName) {
        switch (packageName) {
            case "javax.persistence":
            case "jakarta.persistence":
                return Family.PERSISTENCE;
            case "org.hibernate.annotations":
                return Family.HIBERNATE;
            case "javax.validation.constraints":
            case "jakarta.validation.constraints":
                return Family.VALIDATION;
            default:
                return null;
        }
    }

    /** Whether {@code family}'s packages declare the annotation type {@code simple}. */
    private static boolean declares(Family family, String simple) {
        if (family == Family.PERSISTENCE) {
            return PERSISTENCE.contains(simple);
        } else if (family == Family.HIBERNATE) {
            return HIBERNATE.contains(simple);
        } else {
            return VALIDATION.contains(simple);
        }
    }

    /**
     * Whether a type named {@code name} of {@code unit} is in scope within {@code scope}, the types enclosing what is
     * written there (outermost first): one of them, a member type of one, or a top-level type of the file. A type
     * nested
     * in another, unrelated type isn't.
     */
    static boolean inScope(Unit unit, List<TypeDeclaration> scope, String name) {
        for (TypeDeclaration declaration : scope) {
            boolean member = declaration.nested().stream().anyMatch(nested -> nested.name().equals(name));
            if (declaration.name().equals(name) || member) {
                return true;
            }
        }
        return unit.types().stream().anyMatch(declaration -> declaration.name().equals(name));
    }

    /** An annotation type's family and simple name. */
    private record Qualified(Family family, String simple) {}

    /**
     * The family and simple name the annotation type {@code name}, written in {@code unit}, refers to; {@code local}
     * says
     * which simple names a declaration of the file or its package takes before any wildcard import.
     */
    private static Qualified qualified(Unit unit, String name, Predicate<String> local) {
        int dot = name.lastIndexOf('.');
        if (dot >= 0) {
            Family family = family(name.substring(0, dot));
            return family == null ? null : new Qualified(family, name.substring(dot + 1));
        }
        Import explicit = unit.explicitImport(name);
        if (explicit != null) {
            int at = explicit.path().lastIndexOf('.');
            Family family = at < 0 ? null : family(explicit.path().substring(0, at));
            return family == null ? null : new Qualified(family, explicit.path().substring(at + 1));
        }
        // A wildcard import brings in the name only from the package that declares it, unless a local type takes it.
        if (local.test(name)) {
            return null;
        }
        for (Import imported : unit.imports()) {
            Family family = imported.wildcard() ? family(imported.path()) : null;
            if (family != null && declares(family, name)) {
                return new Qualified(family, name);
            }
        }
        return null;
    }

    /**
     * Whether an annotation is Kotlin's {@code @Transient} ({@code kotlin.jvm.Transient}, which Kotlin imports by
     * default, or an alias of it) on the field, which makes it transient.
     */
    static boolean kotlinTransient(Unit unit, Annotation annotation) {
        if (!unit.kotlin() || !(annotation.target() == null || annotation.target().equals("field"))) {
            return false;
        }
        String name = annotation.name();
        Import explicit = unit.explicitImport(name);
        if (explicit != null) {
            return explicit.path().equals("kotlin.jvm.Transient");
        }
        return name.equals("Transient") || name.equals("jvm.Transient") || name.equals("kotlin.jvm.Transient");
    }

    /**
     * Whether an annotation reaches the field JPA reads. Kotlin puts one without a use-site target on a constructor
     * parameter when its type allows that, as Bean Validation's do, and JPA's don't; {@code @get:} and other targets
     * aren't the field.
     */
    private static boolean reachesField(Annotation annotation, Family family, boolean parameter) {
        if (annotation.target() == null) {
            return !(parameter && family == Family.VALIDATION);
        }
        return annotation.target().equals("field");
    }

    /**
     * Where annotation names are written: a file, and which simple names a type of the file or its package takes before
     * wildcard imports.
     *
     * @param unit the file
     * @param local whether a simple name is taken locally
     */
    record Names(Unit unit, Predicate<String> local) {
        /** Whether the annotation type {@code name} is {@code simple} of {@code family}. */
        boolean is(String name, Family family, String simple) {
            return new Qualified(family, simple).equals(qualified(unit, name, local));
        }
    }

    /** The annotation {@code simple} of {@code family} among {@code annotations}, written where {@code names} says. */
    static Annotation find(Names names, List<Annotation> annotations, Family family, String simple, boolean parameter) {
        for (Annotation annotation : annotations) {
            if (reachesField(annotation, family, parameter) && names.is(annotation.name(), family, simple)) {
                return annotation;
            }
        }
        return null;
    }

    /** An annotation's argument by name, or null; {@code value} is also the single unnamed one. */
    static Expr arg(Annotation annotation, String name) {
        return annotation == null ? null : annotation.arg(name);
    }

    /** The annotations an argument holds: one, or an array of them. */
    static List<Annotation> nested(Expr expr) {
        List<Annotation> found = new ArrayList<>();
        if (expr instanceof Expr.NestedAnnotation annotation) {
            found.add(annotation.annotation());
        } else if (expr instanceof Expr.Array array) {
            for (Expr item : array.items()) {
                found.addAll(nested(item));
            }
        }
        return found;
    }

    /** An enum constant's name: {@code IDENTITY} for {@code GenerationType.IDENTITY}; null for anything else. */
    static String constant(Expr expr) {
        if (expr instanceof Expr.Name name && !name.path().isEmpty()) {
            return name.path().get(name.path().size() - 1);
        }
        return null;
    }

    /** The type a class literal names: {@code Owner} for {@code Owner.class} or {@code Owner::class}; else null. */
    static List<String> classLiteral(Expr expr) {
        return expr instanceof Expr.ClassLiteral literal ? literal.path() : null;
    }

    /** The items of an argument that may be one value or an array of them. */
    static List<Expr> items(Expr expr) {
        if (expr instanceof Expr.Array array) {
            return array.items();
        } else if (expr != null) {
            return List.of(expr);
        } else {
            return List.of();
        }
    }
}
