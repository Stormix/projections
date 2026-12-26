package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * The constant expressions annotation arguments and constant initializers hold: literals, names, class literals,
 * arrays, nested annotations and string concatenation.
 */
abstract class Expressions extends AnnotationArguments {
    Expressions(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }

    /** A constant expression: a primary, or primaries joined with {@code +}. */
    @Override
    final Expr expr() throws Unreadable {
        Expr first = primary();
        if (!at('+')) {
            return first;
        }
        List<Expr> parts = new ArrayList<>();
        parts.add(first);
        while (eat('+')) {
            parts.add(primary());
        }
        return new Expr.Concatenation(parts);
    }

    /**
     * A bracketed primary: a Java (<code>{…}</code>) or Kotlin ({@code […]}) array, or a parenthesized expression.
     */
    Expr bracketed(int open) throws Unreadable {
        bump();
        if (open == '{') {
            return new Expr.Array(elements('}'));
        } else if (open == '[') {
            return new Expr.Array(elements(']'));
        } else {
            Expr inner = expr();
            expect(')');
            return inner;
        }
    }

    Expr primary() throws Unreadable {
        Token token = tok();
        Expr value;
        if (token == null) {
            throw error("expected a constant");
        } else if (token.kind() == Token.Kind.STR) {
            value = new Expr.StringLiteral(token.text());
        } else if (token.kind() == Token.Kind.TEMPLATE) {
            List<Expr> parts = new ArrayList<>();
            for (Token.Piece piece : token.pieces()) {
                parts.add(Templates.interpolated(piece));
            }
            value = new Expr.Template(parts);
        } else if (token.kind() == Token.Kind.NUM) {
            value = new Expr.NumberLiteral(token.text());
        } else if (token.kind() == Token.Kind.CHAR) {
            value = new Expr.Other();
        } else if (token.is('-') && tokAt(1) != null && tokAt(1).kind() == Token.Kind.NUM) {
            bump();
            value = new Expr.NumberLiteral("-" + tok().text());
        } else if (token.is('@')) {
            return new Expr.NestedAnnotation(annotations().get(0));
        } else if (token.is('{') || token.is('[') || token.is('(')) {
            return bracketed(token.punct());
        } else if (token.is('*') && kotlin) {
            bump();
            return primary();
        } else if (token.kind() == Token.Kind.IDENT) {
            return named();
        } else {
            throw error("expected a constant");
        }
        bump();
        return value;
    }

    /** A name: a boolean, a constant or enum constant, a class literal, or a call. */
    Expr named() throws Unreadable {
        List<String> path = dotted();
        if (path.size() == 1 && (path.get(0).equals("true") || path.get(0).equals("false"))) {
            return new Expr.BooleanLiteral(path.get(0).equals("true"));
        } else if (path.size() == 1 && path.get(0).equals("null")) {
            return new Expr.Other();
        }
        if (path.size() > 1 && path.get(path.size() - 1).equals("class")) {
            path.remove(path.size() - 1);
            return new Expr.ClassLiteral(path);
        }
        if (at(':') && atOffset(1, ':') && "class".equals(identAt(2))) {
            i += 3;
            return new Expr.ClassLiteral(path);
        }
        if (at('<')) {
            skipAngles();
        }
        if (at('(')) {
            return call(String.join(".", path));
        }
        return new Expr.Name(path);
    }
}
