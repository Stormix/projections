package com.githubnext.projections.extractor.json;

/** Text that isn't JSON {@link Json} reads: what is wrong, and where. */
public final class JsonParseException extends IllegalArgumentException {
    private static final long serialVersionUID = 1L;

    /**
     * Text that isn't JSON, saying why.
     *
     * @param message what is wrong, and where
     */
    public JsonParseException(String message) {
        super(message);
    }

    /**
     * Text that isn't JSON, saying why, because of {@code cause}.
     *
     * @param message what is wrong
     * @param cause why
     */
    public JsonParseException(String message, Throwable cause) {
        super(message, cause);
    }
}
