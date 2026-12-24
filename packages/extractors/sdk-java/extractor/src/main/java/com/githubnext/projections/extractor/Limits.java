package com.githubnext.projections.extractor;

/** Sizes the SDK uses that aren't the contract's (those are {@link Contract}'s). */
final class Limits {
    /** How much of stdin, or of a tool's pipe, is read at a time. */
    static final int READ_CHUNK_BYTES = 64 * 1024;

    /** How many errors deep a failure's summary follows an exception's causes. */
    static final int MAX_FAILURE_CAUSES = 16;

    /** The most characters a summary of an uncaught exception keeps, as the other SDKs': one line someone reads. */
    static final int MAX_SUMMARY_CHARS = 1000;

    /** The longest type name a failure's summary says. */
    static final int MAX_TYPE_CHARS = 256;

    /** What precedes the kept end of a longer output. */
    static final String OMITTED = "[earlier output omitted]\n";

    /**
     * How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it, it stays
     * inside the 4,096 characters of an extractor's stderr that the runner shows.
     */
    static final int SHOWN_BYTES = 3 * 1024;

    /** A kibibyte, for sizes said to people. */
    static final long KIBIBYTE = 1024;

    /** A mebibyte, for sizes said to people. */
    static final long MEBIBYTE = 1024 * 1024;

    private Limits() {}
}
