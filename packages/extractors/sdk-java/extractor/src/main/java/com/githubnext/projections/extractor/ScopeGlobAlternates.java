package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.ScopeGlob.UnparsedException;
import java.util.ArrayDeque;
import java.util.Deque;

/**
 * How deep a scope glob's alternatives nest, as ScopeGlobParser reads it, counting only those that write something: a
 * group whose branches write nothing is left out of the runner's matcher's expression.
 */
final class ScopeGlobAlternates {
    /**
     * The deepest that alternatives which write something may nest: the runner's matcher writes each as two nested
     * levels of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep.
     */
    private static final int MAX_DEPTH = 124;

    /**
     * An open group of alternatives: the deepest group that writes something closed inside it, and whether anything
     * does.
     */
    private static final class Group {
        private int inner;
        private boolean writes;
    }

    private final Deque<Group> open = new ArrayDeque<>();

    /**
     * Notes the parser's next character: any but one that opens, closes or separates alternatives writes something in
     * the innermost open group.
     */
    void read(String character) {
        Group innermost = open.peek();
        if (innermost != null && !"{".equals(character) && !"}".equals(character) && !",".equals(character)) {
            innermost.writes = true;
        }
    }

    /** Opens a group, at its opening brace. */
    void open() {
        open.push(new Group());
    }

    /**
     * Closes the innermost group, at its closing brace: one whose branches write something nests a level deeper than
     * its deepest, and past MAX_DEPTH the runner's matcher doesn't compile the glob.
     */
    void close() throws UnparsedException {
        Group group = open.pop();
        if (!group.writes) {
            return;
        }
        if (group.inner >= MAX_DEPTH) {
            throw new UnparsedException();
        }
        Group parent = open.peek();
        if (parent != null) {
            parent.inner = Math.max(parent.inner, group.inner + 1);
            parent.writes = true;
        }
    }
}
