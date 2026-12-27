package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.domains.Api;
import java.util.List;

/** A declaration's written form, as every SDK builds it. */
final class WrittenTest {
    private static final String PARAMETERS = "/signatures/0/parameters";

    @Test
    void aWrittenFormsSignatureIsItsFragmentsTextAndAStructuresTextIsItsFragments() {
        String first = PARAMETERS + "/0";
        String second = PARAMETERS + "/1";
        Written written = new Written()
                .push("void ", "/signatures/0/returns", "type")
                .push("f", null, "name")
                .push("(", PARAMETERS, null)
                .push("String", first + "/type", "type")
                .push(" ", first, null)
                .push("a", first, "parameter")
                .push(", ", PARAMETERS, "separator")
                .push("", second, null)
                .push("int", second + "/type", "type")
                .push(" ", second, null)
                .push("b", second, "parameter")
                .push(")", PARAMETERS, null);
        assertEqual("void f(String a, int b)", written.signature());
        List<Api.WrittenFragment> fragments = written.fragments();
        assertEqual(11, fragments.size());
        Api.WrittenFragment open = fragments.get(2);
        assertEqual("(", open.text());
        assertEqual(PARAMETERS, open.of());
        assertEqual(null, open.kind());
        assertEqual(written.signature(), Written.text(fragments));
        assertEqual("int b", Written.text(fragments, second));
        assertEqual("(String a, int b)", Written.text(fragments, PARAMETERS));
        // A pointer belongs to a structure segment by segment, never by a prefix of a segment.
        assertEqual("", Written.text(fragments, "/signatures/0/param"));
    }

    @Test
    void anEmptyWrittenFormHasNoFragments() {
        Written written = new Written().push("");
        assertEqual(List.of(), written.fragments());
        assertEqual("", written.signature());
    }
}
