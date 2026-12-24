package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import java.math.BigDecimal;
import java.util.List;

/** RFC 8785 canonical JSON, as every SDK writes it. */
final class CanonicalJsonTest {
    @Test
    void keysAreInUtf16OrderWithoutWhitespace() {
        assertEqual(
                "{\"\":6,\"A\":5,\"a\":{\"b\":[],\"c\":null},\"😀\":3,\"～\":4}",
                CanonicalJson.write(Json.parse("{\"～\": 4, \"a\": {\"c\": null, \"b\": []}, \"😀\": 3, \"A\": 5, \"\": 6}")));
    }

    @Test
    void numbersAreWrittenAsJavaScriptWritesThem() {
        String[][] cases = {
            {"0", "0"}, {"-0", "0"}, {"1.0", "1"}, {"100.25", "100.25"}, {"9007199254740991", "9007199254740991"},
            {"123456789012345680000", "123456789012345680000"}, {"1e21", "1e+21"}, {"0.000001", "0.000001"},
            {"1e-7", "1e-7"}, {"-1.5e300", "-1.5e+300"}, {"5e-324", "5e-324"},
        };
        for (String[] number : cases) {
            assertEqual(number[1], CanonicalJson.write(Json.parse(number[0])));
        }
        assertEqual(
                "[0.1,42,2.5,0.1]",
                CanonicalJson.write(new JsonArray(List.of(
                        JsonNumber.of(0.1),
                        JsonNumber.of(42),
                        JsonNumber.of(new BigDecimal("2.5")),
                        JsonNumber.of(new BigDecimal("0.10"))))));
    }

    @Test
    void stringsEscapeOnlyWhatJsonMust() {
        assertEqual(
                "\"q \\\" b \\\\ n \\n bell \\u0007 / é 😀 lone \\udc00\"",
                CanonicalJson.write(JsonString.of("q \" b \\ n \n bell \u0007 / é 😀 lone \udc00")));
    }

    @Test
    void aNumberPastADoubleIsAnError() {
        for (String[] number : new String[][] {{"1e400", "Infinity"}, {"-1e400", "-Infinity"}}) {
            JsonObject value = new JsonObject().with("a", new JsonArray(List.of(JsonNumber.of(1), Json.parse(number[0]))));
            IllegalArgumentException error = assertThrows(IllegalArgumentException.class, () -> CanonicalJson.write(value));
            assertEqual("JSON numbers are finite, not " + number[1], error.getMessage());
        }
    }
}
