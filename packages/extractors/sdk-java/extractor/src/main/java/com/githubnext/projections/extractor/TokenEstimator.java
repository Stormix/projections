package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentHashMap;

/** A version's weight table (packages/tokens/weights/&lt;version&gt;.json), read for estimating. */
final class TokenEstimator {
    /**
     * What a piece of one table costs: its lengths' costs in thousandths of a token, and each character past them.
     *
     * @param lengths each length's cost, from length 1
     * @param beyond what each character past the last length costs
     */
    record TokenCosts(long[] lengths, long beyond) {}

    /**
     * A measured range, per mille of the estimate.
     *
     * @param low the low end
     * @param high the high end
     */
    record TokenRange(long low, long high) {}

    /**
     * A range of code points and the class of the characters in it.
     *
     * @param first the first code point
     * @param last the last code point
     * @param charClass the class, as {@link TokenClasses} numbers them
     */
    record ClassRange(int first, int last, int charClass) {}

    /**
     * One family's column of a weight table: its measured range, or the families it spans, and its costs.
     *
     * @param name the family's name
     * @param range its measured range, or null when it spans others
     * @param spans the families it spans, or null when it has a range
     * @param costs each table's costs, by the table's index
     */
    record TokenFamily(String name, TokenRange range, List<String> spans, List<TokenCosts> costs) {}

    /** The token estimator versions this SDK ships, oldest first. */
    static final List<String> VERSIONS = versions();

    private static final Map<String, String> TABLES = tables();

    private static final Map<String, TokenEstimator> READ = new ConcurrentHashMap<>();

    private final String version;
    private final List<String> scripts;

    /** The class of a character no range holds: the {@code other} script's. */
    private final int other;

    /** The classes of code points past ASCII, by range, in order. */
    private final List<ClassRange> ranges;
    private final Set<String> common;
    private final String defaultFamily;
    private final Map<String, TokenFamily> families;

    private TokenEstimator(String version, JsonObject table) {
        this.version = version;
        this.scripts = strings(table.get("scripts"));
        this.other = TokenClasses.ofScript(scripts.indexOf("other"));
        List<ClassRange> classRanges = new ArrayList<>();
        for (JsonValue entry : array(table.get("classes"))) {
            classRanges.add(classRangeOf(entry));
        }
        this.ranges = List.copyOf(classRanges);
        Set<String> words = new HashSet<>();
        for (String word : text(table.get("common")).split(" ")) {
            if (!word.isEmpty()) {
                words.add(word);
            }
        }
        this.common = Collections.unmodifiableSet(words);
        this.defaultFamily = text(table.get("default"));
        List<String> tableNames = new ArrayList<>(TokenClasses.FIXED_TABLES);
        tableNames.addAll(scripts);
        Map<String, TokenFamily> columns = new LinkedHashMap<>();
        JsonObject named = table.object("families");
        for (Map.Entry<String, JsonValue> family : (named == null ? new JsonObject() : named).entrySet()) {
            JsonObject column = family.getValue() instanceof JsonObject object ? object : new JsonObject();
            columns.put(family.getKey(), familyOf(family.getKey(), column, tableNames));
        }
        this.families = Collections.unmodifiableMap(columns);
    }

    /** A version's weight table, read the first time it is used. */
    static TokenEstimator of(String version) {
        if (version == null || !TABLES.containsKey(version)) {
            throw new IllegalArgumentException("unknown token estimator " + Words.quoted(version) + "; expected one of "
                    + String.join(", ", VERSIONS));
        }
        return READ.computeIfAbsent(
                version, known -> new TokenEstimator(known, (JsonObject) Json.parse(TABLES.get(known))));
    }

    String version() {
        return version;
    }

    List<String> scripts() {
        return scripts;
    }

    /** The words that cost one token whatever their shape. */
    Set<String> common() {
        return common;
    }

    /** The class of an ASCII character. */
    private static int asciiClass(int c) {
        if (c >= 'A' && c <= 'Z') {
            return TokenClasses.UPPER;
        } else if (c >= 'a' && c <= 'z') {
            return TokenClasses.LOWER;
        } else if (c >= '0' && c <= '9') {
            return TokenClasses.DIGIT;
        } else if (c == ' ') {
            return TokenClasses.SPACE;
        } else if (c == '\n' || c == '\r') {
            return TokenClasses.NEWLINE;
        } else if (c == '\t' || c == 0x0b || c == '\f') {
            return TokenClasses.BLANK;
        } else {
            return TokenClasses.PUNCT;
        }
    }

    /**
     * A code point's class: ASCII by its rules, anything else by the range holding it, else the {@code other} script.
     */
    int classOf(int code) {
        if (code < TokenClasses.FIRST_NON_ASCII) {
            return asciiClass(code);
        }
        int low = 0;
        int high = ranges.size();
        while (low < high) {
            int middle = (low + high) / 2;
            if (ranges.get(middle).last() < code) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        if (low < ranges.size() && ranges.get(low).first() <= code) {
            return ranges.get(low).charClass();
        } else {
            return other;
        }
    }

    /** A family's column, by name, or the version's default when {@code name} is null. */
    TokenFamily family(String name) {
        String chosen = name == null ? defaultFamily : name;
        TokenFamily column = families.get(chosen);
        if (column != null) {
            return column;
        }
        String known = String.join(", ", new TreeSet<>(families.keySet()));
        throw new IllegalArgumentException("unknown token family " + Words.quoted(chosen) + " in estimator " + version
                + "; expected one of " + known);
    }

    private TokenFamily familyOf(String name, JsonObject column, List<String> tableNames) {
        JsonObject tables = column.object("tables");
        List<TokenCosts> costs = new ArrayList<>();
        for (String table : tableNames) {
            JsonObject entry = tables == null ? null : tables.object(table);
            if (entry == null) {
                throw new IllegalStateException(
                        "token estimator " + version + ": " + name + " has no " + table + " table");
            }
            List<JsonValue> lengths = array(entry.get("lengths"));
            long[] lengthCosts = new long[lengths.size()];
            for (int index = 0; index < lengthCosts.length; index++) {
                lengthCosts[index] = number(lengths.get(index));
            }
            costs.add(new TokenCosts(lengthCosts, number(entry.get("beyond"))));
        }
        JsonObject measured = column.object("range");
        TokenRange range = measured == null
                ? null
                : new TokenRange(number(measured.get("low")), number(measured.get("high")));
        List<String> spans = column.array("spans") == null ? null : strings(column.get("spans"));
        return new TokenFamily(name, range, spans, List.copyOf(costs));
    }

    private ClassRange classRangeOf(JsonValue entry) {
        List<String> parts = strings(entry);
        String name = parts.get(2);
        Integer named = TokenClasses.NAMED.get(name);
        int c = named == null ? TokenClasses.ofScript(scripts.indexOf(name)) : named;
        return new ClassRange(Integer.parseInt(parts.get(0), 16), Integer.parseInt(parts.get(1), 16), c);
    }

    private static List<String> versions() {
        List<String> versions = new ArrayList<>();
        for (String[] table : TokenWeights.TABLES) {
            versions.add(table[0]);
        }
        return List.copyOf(versions);
    }

    private static Map<String, String> tables() {
        Map<String, String> tables = new LinkedHashMap<>();
        for (String[] table : TokenWeights.TABLES) {
            tables.put(table[0], table[1]);
        }
        return Collections.unmodifiableMap(tables);
    }

    private static List<JsonValue> array(JsonValue value) {
        return value instanceof JsonArray array ? array : List.of();
    }

    private static List<String> strings(JsonValue value) {
        List<String> strings = new ArrayList<>();
        for (JsonValue item : array(value)) {
            strings.add(text(item));
        }
        return List.copyOf(strings);
    }

    private static String text(JsonValue value) {
        return value instanceof JsonString string ? string.value() : "";
    }

    private static long number(JsonValue value) {
        return value instanceof JsonNumber number ? number.longValue() : 0;
    }
}
