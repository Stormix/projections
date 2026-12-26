package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractors.jpa.Index.At;
import com.githubnext.projections.extractors.jpa.Index.Placed;
import java.util.List;

/**
 * Constant names in annotation arguments, such as {@code @Table(name = Tables.OWNERS)}, resolved through an
 * {@link Index} to the values they hold, and the values of the constant expressions they're used in.
 */
final class ConstantValues {
    private final Index index;

    ConstantValues(Index index) {
        this.index = index;
    }
    /** How many constants may refer through each other before resolution gives up. */
    private static final int DEPTH = 8;


    /** A Kotlin top-level property {@code member} of a file in {@code packageName}. */
    private Placed topLevel(String packageName, String member) {
        for (int file = 0; file < index.sources.size(); file++) {
            Unit unit = index.sources.get(file).unit();
            for (Field field : unit.properties()) {
                if (field.name().equals(member)) {
                    if (unit.packageName().equals(packageName)) {
                        return new Placed(field, new At(file, List.of()));
                    }
                    break;
                }
            }
        }
        return null;
    }

    /** {@code member} of what an import names: a type's field, or a Kotlin top-level property of a package. */
    private Placed member(String owner, String member) {
        int type = index.find(owner);
        return type >= 0 ? index.field(type, member) : topLevel(owner, member);
    }

    /**
     * A field named {@code name} visible at {@code at}, as the compilers look: an enclosing type (or its companion), a
     * Kotlin top-level property of the file, one an explicit (static) import names, one of the file's package, then one
     * of a wildcard import.
     */
    private Placed visible(At at, String name) {
        for (int depth = at.scope().size() - 1; depth >= 0; depth--) {
            int type = index.find(index.qualifiedScope(at, depth));
            Placed found = type >= 0 ? index.field(type, name) : null;
            if (found != null) {
                return found;
            }
        }
        Unit unit = index.unit(at.file());
        for (Field field : unit.properties()) {
            if (field.name().equals(name)) {
                return new Placed(field, new At(at.file(), List.of()));
            }
        }
        Import explicit = unit.explicitImport(name);
        if (explicit != null) {
            int dot = explicit.path().lastIndexOf('.');
            return dot < 0 ? null : member(explicit.path().substring(0, dot), explicit.path().substring(dot + 1));
        }
        Placed packaged = topLevel(unit.packageName(), name);
        if (packaged != null) {
            return packaged;
        }
        for (Import imported : unit.imports()) {
            Placed found = imported.wildcard() ? member(imported.path(), name) : null;
            if (found != null) {
                return found;
            }
        }
        return null;
    }

    /** The field a (possibly qualified) constant name written at {@code at} refers to. */
    private Placed constant(At at, List<String> path) {
        if (path.isEmpty()) {
            return null;
        } else if (path.size() == 1) {
            return visible(at, path.get(0));
        } else {
            int type = index.resolve(at, path.subList(0, path.size() - 1));
            return type >= 0 ? index.field(type, path.get(path.size() - 1)) : null;
        }
    }

    private Constant valueAt(At at, Expr expr, int depth) {
        if (expr instanceof Expr.StringLiteral text) {
            return new Constant.StringValue(text.value());
        } else if (expr instanceof Expr.NumberLiteral number) {
            return IntegerLiterals.integer(number.text(), index.unit(at.file()).kotlin());
        } else if (expr instanceof Expr.BooleanLiteral bool) {
            return new Constant.BooleanValue(bool.value());
        } else if (expr instanceof Expr.Template template) {
            StringBuilder text = new StringBuilder();
            for (Expr part : template.parts()) {
                Constant value = valueAt(at, part, depth);
                if (value == null) {
                    return null;
                }
                text.append(value.display());
            }
            return new Constant.StringValue(text.toString());
        } else if (expr instanceof Expr.Concatenation concatenation) {
            Constant sum = null;
            for (Expr part : concatenation.parts()) {
                Constant value = valueAt(at, part, depth);
                if (value == null) {
                    return null;
                }
                sum = sum == null ? value : sum.plus(value);
                if (sum == null) {
                    return null;
                }
            }
            return sum;
        } else if (expr instanceof Expr.Name name && depth < DEPTH) {
            Placed found = constant(at, name.path());
            if (found == null || found.field().value() == null) {
                return null;
            }
            Constant value = valueAt(found.at(), found.field().value(), depth + 1);
            TypeRef type = found.field().type();
            return value == null ? null : value.declared(type == null ? null : type.simple());
        } else {
            return null;
        }
    }

    /**
     * The value a constant expression written at {@code at} holds, following constant names; null when it isn't one.
     */
    Constant value(At at, Expr expr) {
        return valueAt(at, expr, 0);
    }

    /** The string a constant expression written at {@code at} holds, or null. */
    String text(At at, Expr expr) {
        return value(at, expr) instanceof Constant.StringValue text ? text.value() : null;
    }
}
