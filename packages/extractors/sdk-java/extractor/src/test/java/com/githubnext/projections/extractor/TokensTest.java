package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.List;

/** Token estimates: named estimators, their ranges, and the definition's estimator. */
final class TokensTest {
    private static final String TEXT = "The quick brown fox jumps over the lazy dog.";

    @Test
    void namesItsEstimatorsOldestFirst() {
        assertEqual("1", Tokens.ESTIMATORS.get(0));
        assertThrows(UnsupportedOperationException.class, () -> Tokens.ESTIMATORS.add("2"));
    }

    @Test
    void estimatesNothingForEmptyTextAndAtLeastOneTokenOtherwise() {
        assertEqual(new TokenEstimate(0, 0, 0, "1", "typical"), Tokens.estimate("", "1", null));
        TokenEstimate one = Tokens.estimate(".", "1", "o200k");
        assertEqual(1L, one.estimate());
        assertEqual(1L, one.low());
    }

    @Test
    void spansTheRangesOfTheFamiliesTheDefaultSpans() {
        TokenEstimate typical = Tokens.estimate(TEXT, "1", null);
        long low = Long.MAX_VALUE;
        long high = Long.MIN_VALUE;
        for (String family : List.of("o200k", "claude", "gemini")) {
            TokenEstimate each = Tokens.estimate(TEXT, "1", family);
            low = Math.min(low, each.low());
            high = Math.max(high, each.high());
        }
        assertEqual(low, typical.low());
        assertEqual(high, typical.high());
    }

    @Test
    void takesALoneSurrogateAsACodePointOfItsOwn() {
        String text = "a\ud83d \udc00b \ud83d\ude00";
        StringBuilder rejoined = new StringBuilder();
        for (JsonValue piece : Tokens.pieces(text, "1")) {
            rejoined.append(((JsonString) ((JsonArray) piece).get(0)).value());
        }
        assertEqual(text, rejoined.toString());
        assertTrue(Tokens.estimate("\udc00", "1", null).estimate() >= 1, "a lone surrogate costs a token");
    }

    @Test
    void refusesUnknownEstimatorsAndFamilies() {
        IllegalArgumentException version =
                assertThrows(IllegalArgumentException.class, () -> Tokens.estimate("a", "0", null));
        assertEqual("unknown token estimator \"0\"; expected one of 1", version.getMessage());
        assertThrows(IllegalArgumentException.class, () -> Tokens.estimate("a", null, null));
        IllegalArgumentException family =
                assertThrows(IllegalArgumentException.class, () -> Tokens.estimate("a", "1", "gpt2"));
        assertEqual(
                "unknown token family \"gpt2\" in estimator 1; expected one of cl100k, claude, gemini, o200k, typical",
                family.getMessage());
    }

    @Test
    void estimatesWithTheDefinitionsEstimator() {
        JsonObject definition = (JsonObject) Json.parse("{\"tokens\": {\"estimator\": \"1\", \"family\": \"claude\"}}");
        assertEqual(Tokens.estimate(TEXT, "1", "claude"), RequestTokens.estimate(definition, TEXT, null));
        assertEqual(Tokens.estimate(TEXT, "1", "gemini"), RequestTokens.estimate(definition, TEXT, "gemini"));
        IllegalStateException none = assertThrows(
                IllegalStateException.class, () -> RequestTokens.estimate(new JsonObject(), TEXT, null));
        assertEqual(Words.say(Messages.TOKENS_NEED_ESTIMATOR, "function", "estimateTokens"), none.getMessage());
    }
}
