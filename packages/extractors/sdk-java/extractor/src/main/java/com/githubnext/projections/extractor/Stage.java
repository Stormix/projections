package com.githubnext.projections.extractor;

import java.util.Objects;

/**
 * One named step of a composition ({@link Pipeline}): it reads and adds to the context a run shares, such as what a
 * library read and the items it draws. Its name is a stable extension point: an extension puts its own stages before or
 * after it, replaces it or removes it by name.
 *
 * <pre>{@code
 * Stage<Model> read = new Stage<>("acme/read", model -> model.services().addAll(MyReader.read(model.root())));
 * }</pre>
 *
 * @param <C> the context the composition's stages share in one run, which the library names
 */
public final class Stage<C> {
    /**
     * What a stage does over the context; it may throw any exception, which fails the run.
     *
     * @param <C> the context
     */
    @FunctionalInterface
    public interface Step<C> {
        /**
         * Runs the step over {@code context}.
         *
         * @param context the context the run shares
         * @throws Exception the step failed
         */
        void run(C context) throws Exception;
    }

    private final String name;
    private final Step<C> step;

    /**
     * A stage named {@code name} that runs {@code step} over the context.
     *
     * @param name the stage's name, unique in its composition
     * @param step what the stage does; an exception fails the run
     */
    public Stage(String name, Step<C> step) {
        if (name == null || name.isEmpty()) {
            throw new IllegalArgumentException("A stage needs a name");
        }
        this.name = name;
        this.step = Objects.requireNonNull(step, "step");
    }

    /**
     * The stage's name.
     *
     * @return the name, unique in its composition
     */
    public String name() {
        return name;
    }

    /**
     * Runs the stage over {@code context}, alone: a composition runs its stages in order.
     *
     * @param context the context the run shares
     * @throws Exception the stage failed
     */
    public void run(C context) throws Exception {
        step.run(context);
    }

    @Override
    public String toString() {
        return name;
    }
}
