package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonParseException;
import com.githubnext.projections.extractor.json.JsonString;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.util.Optional;

/** The JDK-only JSON reader and writer: strict as the Engine reads JSON, and written as JavaScript writes it. */
final class JsonTest {
    @Test
    void refusesWhatIsNotStrictJson() {
        for (String text : new String[] {
            "{\"a\": 1, \"a\": 2}", "[1,]", "{\"a\": 1,}", "01", "1.", ".5", "NaN", "'a'", "[1] [2]", "// x\n1", "\"\t\"",
            "\"\\u0\u066661\"", "\uFEFF1",
        }) {
            assertThrows(JsonParseException.class, () -> Json.parse(text));
        }
        assertThrows(JsonParseException.class, () -> Json.parse(new byte[] {'"', (byte) 0xc3, '"'}));
        assertThrows(JsonParseException.class, () -> Json.parse("[".repeat(600) + "]".repeat(600)));
    }

    @Test
    void keepsNumbersAsWritten() {
        JsonArray numbers = (JsonArray) Json.parse("[12345678901234567890123, 1.50, 1e400, -0]");
        assertEqual("[12345678901234567890123,1.50,1e400,-0]", numbers.toJson());
        assertEqual(JsonNumber.of(1.5), numbers.get(1));
        assertTrue(!((JsonNumber) numbers.get(0)).isLong(), "a number past a long's range isn't a long");
    }

    @Test
    void writesNumbersAsJavaScriptDoes() {
        assertEqual("0", JsonNumber.of(-0.0).toJson());
        assertEqual("0.1", JsonNumber.of(0.1).toJson());
        assertEqual("1.5", JsonNumber.of(1.5).toJson());
        assertEqual("100", JsonNumber.of(100.0).toJson());
        assertEqual("123456789012345680000", JsonNumber.of(123456789012345678901.0).toJson());
        assertEqual("1e+21", JsonNumber.of(1e21).toJson());
        assertEqual("0.000001", JsonNumber.of(0.000001).toJson());
        assertEqual("1e-7", JsonNumber.of(1e-7).toJson());
        assertEqual("1.7976931348623157e+308", JsonNumber.of(Double.MAX_VALUE).toJson());
        assertEqual("5e-324", JsonNumber.of(Double.MIN_VALUE).toJson());
        // Powers of two, whose nearest decimal can miss where a neighbor reads back.
        assertEqual("5.684341886080802e-14", JsonNumber.of(Math.scalb(1.0, -44)).toJson());
        assertEqual("6.189700196426902e+26", JsonNumber.of(Math.scalb(1.0, 89)).toJson());
        IllegalArgumentException infinite = assertThrows(IllegalArgumentException.class, () -> JsonNumber.of(Double.NaN));
        assertEqual("JSON numbers are finite, not NaN", infinite.getMessage());
    }

    @Test
    void anExactNumbersTextKeepsAnIntegerApartFromADouble() {
        assertEqual(Optional.empty(), JsonNumber.of(9007199254740991L).exactText());
        assertEqual(Optional.of("9007199254740992"), JsonNumber.of(9007199254740992L).exactText());
        assertEqual(Optional.of("18446744073709551615"), JsonNumber.of(new BigInteger("18446744073709551615")).exactText());
        // JavaScript writes the double 1e16 as digits, which are still a double's.
        assertEqual("10000000000000000", JsonNumber.of(1e16).toJson());
        assertEqual(Optional.of("1e+16"), JsonNumber.of(1e16).exactText());
        assertEqual(Optional.empty(), JsonNumber.of(1.5e300 / 1e300).exactText());
        assertEqual(Optional.of("1e+400"), ((JsonNumber) Json.parse("10E399")).exactText());
        // At BigDecimal's exponent limit, the exponent is still the number's.
        assertEqual(Optional.of("1e+2147483648"), ((JsonNumber) Json.parse("10e2147483647")).exactText());
        assertEqual(Optional.of("1e+2147483649"), ((JsonNumber) Json.parse("100e2147483647")).exactText());
        assertEqual(Optional.of("1e+20"), JsonNumber.of(new BigDecimal("1E+20")).exactText());
        assertEqual(Optional.of("100000000000000000000"), JsonNumber.of(new BigDecimal("100000000000000000000")).exactText());
    }

    @Test
    void anExactNumberIsReadBackAsItWasWritten() {
        assertEqual(Optional.of("-9223372036854775808"), JsonNumber.exact("-9223372036854775808").flatMap(JsonNumber::exactText));
        assertEqual(JsonNumber.of(1e308), JsonNumber.exact("1e+308").orElseThrow());
        JsonNumber held = JsonNumber.exact("1.00000000000000000001e+20").orElseThrow();
        assertEqual(Optional.of("1.00000000000000000001e+20"), held.exactText());
        assertEqual(JsonNumber.of(12), JsonNumber.exact("12").orElseThrow());
        for (String text : new String[] {"n/a", "007", "+5", "1E+20", "1e20", "1.0e+20"}) {
            assertEqual(Optional.empty(), JsonNumber.exact(text));
        }
    }

    @Test
    void writesStringsAsJavaScriptDoes() {
        String text = "\"\\\n\u0001é😀\ud800";
        assertEqual("\"\\\"\\\\\\n\\u0001é😀\\ud800\"", JsonString.of(text).toJson());
        assertEqual(text, ((JsonString) Json.parse(JsonString.of(text).toJson())).value());
    }

    @Test
    void readsUtf8AndKeepsMemberOrder() {
        JsonObject object = (JsonObject) Json.parse("{\"b\": \"é\", \"a\": [true, null]}".getBytes(StandardCharsets.UTF_8));
        assertEqual("{\"b\":\"é\",\"a\":[true,null]}", object.toJson());
        assertEqual(object, Json.parse("{\"a\": [true, null], \"b\": \"é\"}"));
    }
}
