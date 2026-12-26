package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Every type the scanned sources declare, by qualified name, and how a name written in one file resolves to one of
 * them: nested types, imports, the file's package and wildcard imports, as the Java and Kotlin compilers look.
 * Constant names in annotation arguments resolve through it to the values they hold ({@link ConstantValues}).
 */
final class Index {
    /**
     * A declared type with where it is declared: its file, and the types enclosing it, outermost first.
     *
     * @param file the source's index
     * @param declaration the type
     * @param qualified its qualified name
     * @param outer the types enclosing it, outermost first
     */
    record Declared(int file, TypeDeclaration declaration, String qualified, List<TypeDeclaration> outer) {}

    /**
     * Where a name is written: a file, and the types enclosing it (innermost last).
     *
     * @param file the source's index
     * @param scope the types enclosing it, outermost first
     */
    record At(int file, List<TypeDeclaration> scope) {}

    /**
     * A field with where it is written.
     *
     * @param field the field
     * @param at where it is written
     */
    record Placed(Field field, At at) {}

    final List<Source> sources;

    final List<Declared> types = new ArrayList<>();

    private final Map<String, Integer> byName = new HashMap<>();

    Index(List<Source> sources) {
        this.sources = sources;
        for (int file = 0; file < sources.size(); file++) {
            Unit unit = sources.get(file).unit();
            for (TypeDeclaration declaration : unit.types()) {
                declare(file, unit.packageName(), List.of(), declaration);
            }
        }
        for (int index = 0; index < types.size(); index++) {
            // The first file in path order wins a name two declare.
            byName.putIfAbsent(types.get(index).qualified(), index);
        }
    }

    private void declare(int file, String prefix, List<TypeDeclaration> outer, TypeDeclaration declaration) {
        String qualified = prefix.isEmpty() ? declaration.name() : prefix + "." + declaration.name();
        types.add(new Declared(file, declaration, qualified, outer));
        List<TypeDeclaration> scope = new ArrayList<>(outer);
        scope.add(declaration);
        for (TypeDeclaration nested : declaration.nested()) {
            declare(file, qualified, List.copyOf(scope), nested);
        }
    }

    Unit unit(int file) {
        return sources.get(file).unit();
    }

    /** Where the members of a declared type are written: inside it. */
    At inside(int index) {
        Declared declared = types.get(index);
        List<TypeDeclaration> scope = new ArrayList<>(declared.outer());
        scope.add(declared.declaration());
        return new At(declared.file(), scope);
    }

    /** Where a declared type's annotations are written: in the scope enclosing it, not inside it. */
    At around(int index) {
        Declared declared = types.get(index);
        return new At(declared.file(), declared.outer());
    }

    /** The index of the type named {@code qualified}, or -1. */
    int find(String qualified) {
        return byName.getOrDefault(qualified, -1);
    }

    /** The qualified names a simple name may stand for at {@code at}, most specific first. */
    private List<String> candidates(At at, String name) {
        List<String> found = new ArrayList<>();
        for (int depth = at.scope().size() - 1; depth >= 0; depth--) {
            TypeDeclaration declaration = at.scope().get(depth);
            String enclosing = qualifiedScope(at, depth);
            if (declaration.name().equals(name)) {
                found.add(enclosing);
            }
            if (declaration.nested().stream().anyMatch(nested -> nested.name().equals(name))) {
                found.add(enclosing + "." + name);
            }
        }
        Unit unit = unit(at.file());
        // An explicit import decides the name, whether or not the sources declare what it imports.
        Import explicit = unit.explicitImport(name);
        if (explicit != null) {
            found.add(explicit.path());
            return found;
        }
        found.add(unit.packageName().isEmpty() ? name : unit.packageName() + "." + name);
        for (Import imported : unit.imports()) {
            if (imported.wildcard()) {
                found.add(imported.path() + "." + name);
            }
        }
        found.add(name);
        return found;
    }

    /** The qualified name of the scope's type at {@code depth}. */
    String qualifiedScope(At at, int depth) {
        List<String> names = new ArrayList<>();
        String packageName = unit(at.file()).packageName();
        if (!packageName.isEmpty()) {
            names.add(packageName);
        }
        for (int each = 0; each <= depth; each++) {
            names.add(at.scope().get(each).name());
        }
        return String.join(".", names);
    }

    /** The scanned type a (possibly qualified) name written at {@code at} refers to, or -1. */
    int resolve(At at, List<String> path) {
        if (path.isEmpty()) {
            return -1;
        }
        List<String> rest = path.subList(1, path.size());
        for (String base : candidates(at, path.get(0))) {
            List<String> parts = new ArrayList<>();
            parts.add(base);
            parts.addAll(rest);
            int found = find(String.join(".", parts));
            if (found >= 0) {
                return found;
            }
        }
        return -1;
    }

    /**
     * Whether a simple type name written at {@code at} is taken by a type in scope there (an enclosing type, a member
     * type of one, or a type of the file or its package) before any wildcard import, as the compilers resolve names.
     */
    boolean local(At at, String name) {
        Unit unit = unit(at.file());
        String qualified = unit.packageName().isEmpty() ? name : unit.packageName() + "." + name;
        return Jpa.inScope(unit, at.scope(), name) || find(qualified) >= 0;
    }

    /** A field of a declared type or its companion object, with where it is written; null when it has none. */
    Placed field(int index, String name) {
        TypeDeclaration declaration = types.get(index).declaration();
        for (Field field : declaration.fields()) {
            if (field.name().equals(name)) {
                return new Placed(field, inside(index));
            }
        }
        // A companion object, named or not.
        for (TypeDeclaration nested : declaration.nested()) {
            if (nested.kind() == TypeKind.OBJECT && nested.modifiers().contains("companion")) {
                for (Field field : nested.fields()) {
                    if (field.name().equals(name)) {
                        List<TypeDeclaration> scope = new ArrayList<>(inside(index).scope());
                        scope.add(nested);
                        return new Placed(field, new At(types.get(index).file(), scope));
                    }
                }
                return null;
            }
        }
        return null;
    }

    /**
     * The value a constant expression written at {@code at} holds, following constant names; null when it isn't one.
     */
    Constant value(At at, Expr expr) {
        return new ConstantValues(this).value(at, expr);
    }

    /** The string a constant expression written at {@code at} holds, or null. */
    String text(At at, Expr expr) {
        return new ConstantValues(this).text(at, expr);
    }
}
