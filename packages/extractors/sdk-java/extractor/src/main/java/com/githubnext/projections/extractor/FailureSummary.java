package com.githubnext.projections.extractor;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

/**
 * A failure report's summary of an exception the extractor didn't throw with {@link Extractor#fail}, in the SDK's words
 * alone (.decisions/0034-failure-summaries-are-the-sdks-words.md), or with {@link Summaries#MESSAGES} its messages, a
 * tool still said in the SDK's words.
 */
final class FailureSummary {
    /** What a failure's summary says of an extractor that failed, when it says nothing more. */
    private static final String EXTRACTOR_FAILED = Messages.EXTRACTOR_FAILED;

    private FailureSummary() {}

    /**
     * A failure's summary for {@code error}, in the SDK's words alone
     * (.decisions/0034-failure-summaries-are-the-sdks-words.md): which stages failed ({@link StageFailedException}),
     * outermost first, then which tool and how ({@link ToolException}), else that the extractor failed, with the
     * exception's type. Never a message: one could repeat what a tool was given or wrote, or a secret. With
     * {@link Summaries#MESSAGES}, the messages instead, a tool still said in the SDK's words. Either way, a failed
     * tool's purpose, the author's words, leads it, once.
     */
    static String of(Throwable error, Summaries summaries) {
        Unpurposed unpurposed = unpurposed(error, summaries);
        if (unpurposed.tool() == null || unpurposed.tool().purpose() == null) {
            return unpurposed.summary();
        }
        return SummaryText.summarized(unpurposed.tool().purpose() + " failed: " + unpurposed.summary());
    }

    private record Unpurposed(String summary, ToolException tool) {}

    private static Unpurposed unpurposed(Throwable error, Summaries summaries) {
        boolean messages = summaries == Summaries.MESSAGES;
        // A failed tool's whole message, which ends with what it wrote: no other message may share it.
        String toolMessage = messages ? SummaryText.wholeToolMessageIn(error) : "";
        List<String> stages = new ArrayList<>();
        List<String> said = new ArrayList<>();
        String type = null;
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        Throwable at = error;
        for (int depth = 0; at != null && depth < Limits.MAX_FAILURE_CAUSES && seen.add(at); depth++, at = at.getCause()) {
            if (at instanceof ToolException tool) {
                List<String> words = new ArrayList<>(messages ? said : stages);
                words.add(toolSummary(tool));
                return new Unpurposed(SummaryText.summarized(String.join(": ", words)), tool);
            } else if (at instanceof StageFailedException stage) {
                String words = "The stage `" + stage.stageName() + "` failed";
                if (!stages.contains(words)) {
                    stages.add(words);
                    said.add(words);
                }
            } else {
                if (type == null) {
                    type = typeOf(at);
                }
                // A message is read only when it may be shared: an override of getMessage can do anything.
                String own = messages ? SummaryText.own(at, toolMessage) : "";
                if (!own.isEmpty() && !said.contains(own)) {
                    said.add(own);
                }
            }
        }
        if (messages) {
            String shared = String.join(": ", said);
            return new Unpurposed(shared.isEmpty() ? EXTRACTOR_FAILED : SummaryText.summarized(shared), null);
        }
        String failed = EXTRACTOR_FAILED;
        if (!stages.isEmpty()) {
            failed = stages.remove(stages.size() - 1);
        }
        stages.add(type == null ? failed : failed + " with " + type);
        return new Unpurposed(SummaryText.summarized(String.join(": ", stages)), null);
    }

    /** The type {@code error} is ({@code java.lang.IllegalStateException}), as a summary may say it: a name, never text. */
    private static String typeOf(Throwable error) {
        for (String name : List.of(error.getClass().getName(), error.getClass().getSimpleName())) {
            if (!name.isEmpty() && name.length() <= Limits.MAX_TYPE_CHARS && name.chars().allMatch(FailureSummary::typeNameChar)) {
                return name;
            }
        }
        return null;
    }

    /** Whether {@code c} can be in a type's name as a summary says it. */
    private static boolean typeNameChar(int c) {
        boolean letterOrDigit = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
        return letterOrDigit || c == '.' || c == '_' || c == '$';
    }

    /** What a failed tool says in a summary: which tool it was and how it ended. */
    private static String toolSummary(ToolException failed) {
        String tool = failed.tool();
        boolean named = tool != null && !tool.isEmpty();
        if (failed instanceof ToolFailedException exited) {
            return named ? tool + " exited with exit code " + exited.exitCode() : ToolFailedException.UNNAMED;
        } else if (failed instanceof ToolOutputTooLargeException over) {
            return named
                    ? ToolOutputTooLargeException.described(tool, over.limit(), over.written(), over.extractionLimit())
                    : ToolOutputTooLargeException.UNNAMED;
        } else if (failed instanceof ToolNotStartedException) {
            return named ? "Could not start " + tool : ToolNotStartedException.UNNAMED;
        } else {
            return named ? tool + " failed" : ToolFailedException.UNNAMED;
        }
    }
}
