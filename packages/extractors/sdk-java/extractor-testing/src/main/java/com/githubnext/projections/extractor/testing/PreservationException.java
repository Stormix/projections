package com.githubnext.projections.extractor.testing;

/**
 * An extension doesn't preserve its built-in (see {@link Preservation}): it lost or changed a built-in item, changed the
 * schema, drew another extraction when run again, or drew one that isn't well formed.
 */
public final class PreservationException extends AssertionError {
    private static final long serialVersionUID = 1L;

    /**
     * An extension doesn't preserve its built-in, as {@code message} says.
     *
     * @param message what it lost, changed or drew
     */
    public PreservationException(String message) {
        super(message);
    }

    /**
     * An extension doesn't preserve its built-in, as {@code message} says, because of {@code cause}.
     *
     * @param message what it lost, changed or drew
     * @param cause the failure behind it
     */
    public PreservationException(String message, Throwable cause) {
        super(message, cause);
    }
}
