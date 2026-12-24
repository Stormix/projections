package com.githubnext.projections.extractor;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * An ordered, immutable composition of named stages: a library's defaults, or an extension of them. Each operation
 * ({@link #before}, {@link #after}, {@link #replace}, {@link #without}) returns a new composition and leaves this one
 * as it is. A composition is checked as it is composed: an operation that names a stage the composition doesn't have,
 * or that leaves it two stages with one name, throws an {@link IllegalStateException} saying so, so no stage runs in a
 * composition that isn't what its author meant.
 *
 * <pre>{@code
 * Pipeline<Model> pipeline = Library.defaults().after("acme/read", new Stage<>("team/owners", Owners::add));
 * pipeline.run(model);
 * }</pre>
 *
 * @param <C> the context the stages share in one run, which the library names: a type of its own, holding what it
 *     read and what it draws
 */
public final class Pipeline<C> implements Iterable<Stage<C>> {
    private static final String SEPARATOR = ", ";

    private final List<Stage<C>> stages;

    /**
     * A composition of {@code stages}, in the order they run.
     *
     * @param stages the stages, each with a name none of the others has
     * @throws IllegalStateException two of the stages have one name
     */
    @SafeVarargs
    @SuppressWarnings("varargs") // Only read, into a list of its own.
    public Pipeline(Stage<C>... stages) {
        this(copied(stages));
    }

    /**
     * A composition of {@code stages}, in the order they run.
     *
     * @param stages the stages, each with a name none of the others has
     * @throws IllegalStateException two of the stages have one name
     */
    public Pipeline(List<Stage<C>> stages) {
        this.stages = List.copyOf(stages);
        Set<String> seen = new HashSet<>();
        for (Stage<C> stage : this.stages) {
            if (!seen.add(stage.name())) {
                throw new IllegalStateException(
                        Words.say(Messages.STAGE_DUPLICATE, "name", stage.name(), "stages", String.join(SEPARATOR, names())));
            }
        }
    }

    /**
     * The stages, in the order they run.
     *
     * @return the stages
     */
    public List<Stage<C>> stages() {
        return stages;
    }

    /**
     * The stages' names, in the order they run.
     *
     * @return the names
     */
    public List<String> names() {
        return stages.stream().map(Stage::name).toList();
    }

    /**
     * This composition with {@code added} put before the stage named {@code name}.
     *
     * @param name the stage to run them before
     * @param added the stages to add, in the order they run
     * @return the new composition
     * @throws IllegalStateException the composition has no stage named {@code name}, or would have two stages with one
     *     name
     */
    @SafeVarargs
    @SuppressWarnings("varargs") // Only read, into a list of its own.
    public final Pipeline<C> before(String name, Stage<C>... added) {
        int at = indexOf(name, "before");
        List<Stage<C>> composed = new ArrayList<>(stages);
        composed.addAll(at, copied(added));
        return new Pipeline<>(composed);
    }

    /**
     * This composition with {@code added} put after the stage named {@code name}.
     *
     * @param name the stage to run them after
     * @param added the stages to add, in the order they run
     * @return the new composition
     * @throws IllegalStateException the composition has no stage named {@code name}, or would have two stages with one
     *     name
     */
    @SafeVarargs
    @SuppressWarnings("varargs") // Only read, into a list of its own.
    public final Pipeline<C> after(String name, Stage<C>... added) {
        int at = indexOf(name, "after");
        List<Stage<C>> composed = new ArrayList<>(stages);
        composed.addAll(at + 1, copied(added));
        return new Pipeline<>(composed);
    }

    /**
     * This composition with {@code stage} in place of the stage named {@code name}.
     *
     * @param name the stage to replace
     * @param stage the stage to run instead
     * @return the new composition
     * @throws IllegalStateException the composition has no stage named {@code name}, or would have two stages with one
     *     name
     */
    public Pipeline<C> replace(String name, Stage<C> stage) {
        int at = indexOf(name, "in place of");
        List<Stage<C>> composed = new ArrayList<>(stages);
        composed.set(at, Objects.requireNonNull(stage, "stage"));
        return new Pipeline<>(composed);
    }

    /**
     * This composition without the stage named {@code name}.
     *
     * @param name the stage to remove
     * @return the new composition
     * @throws IllegalStateException the composition has no stage named {@code name}
     */
    public Pipeline<C> without(String name) {
        int at = indexOf(name, "without");
        List<Stage<C>> composed = new ArrayList<>(stages);
        composed.remove(at);
        return new Pipeline<>(composed);
    }

    /**
     * Runs each stage over {@code context}, in order, and stops at the first that fails.
     *
     * @param context the context the stages share
     * @throws StageFailedException a stage failed; its exception is the cause
     */
    public void run(C context) {
        for (Stage<C> stage : stages) {
            try {
                stage.run(context);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new StageFailedException(stage.name(), interrupted);
            } catch (Exception failure) {
                throw new StageFailedException(stage.name(), failure);
            }
        }
    }

    @Override
    public Iterator<Stage<C>> iterator() {
        return stages.iterator();
    }

    /** The stages' names, in order. */
    @Override
    public String toString() {
        return String.join(SEPARATOR, names());
    }

    /** {@code stages} as a list, each read from the array rather than the array itself kept. */
    private static <C> List<Stage<C>> copied(Stage<C>[] stages) {
        List<Stage<C>> copy = new ArrayList<>(stages.length);
        for (Stage<C> stage : stages) {
            copy.add(Objects.requireNonNull(stage, "stage"));
        }
        return copy;
    }

    private int indexOf(String name, String place) {
        Objects.requireNonNull(name, "name");
        for (int at = 0; at < stages.size(); at++) {
            if (stages.get(at).name().equals(name)) {
                return at;
            }
        }
        throw new IllegalStateException(Words.say(
                Messages.STAGE_MISSING, "place", place, "name", name, "stages", String.join(SEPARATOR, names())));
    }
}
