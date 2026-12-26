package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.Objects;
import java.util.function.UnaryOperator;

/**
 * A physical naming strategy: the physical name of each table, column and namespace (schema or catalog) JPA names, and
 * a join table's default name. A quoted name ({@code "\"Order\""} or {@code "`Order`"}) never reaches it: it is kept as
 * written.
 *
 * <p>{@link #jpa()} keeps JPA's names as they are, as Hibernate's default physical naming strategy does: the entity
 * name
 * for a table, the attribute name for a column. {@link #springBoot()} follows Spring Boot's defaults: Hibernate's
 * {@code CamelCaseToUnderscoresNamingStrategy} ({@code PhysicalNamingStrategySnakeCaseImpl} in Hibernate 7) for every
 * name, explicit ones included, and {@code SpringImplicitNamingStrategy}'s join table names. A team's own strategy, as
 * a
 * {@code PhysicalNamingStrategy} of its own applies it, is one of these with the tables, columns, namespaces or join
 * tables named its way. As in Hibernate, the table naming applies to every table, a join table's implicit name
 * included.
 * A strategy is immutable: each of {@link #named}, {@link #tables}, {@link #columns}, {@link #namespaces} and
 * {@link #joinTables} returns a new one.
 */
public final class Naming {
    /** The {@code inputs.naming} value of {@link #jpa()}. */
    public static final String NAMING_JPA = "jpa";

    /** The {@code inputs.naming} value of {@link #springBoot()}. */
    public static final String NAMING_SPRING_BOOT = "spring-boot";

    private final String name;
    private final UnaryOperator<String> tables;
    private final UnaryOperator<String> columns;
    private final UnaryOperator<String> namespaces;
    private final JoinTableNaming joinTables;

    private Naming(
            String name,
            UnaryOperator<String> tables,
            UnaryOperator<String> columns,
            UnaryOperator<String> namespaces,
            JoinTableNaming joinTables) {
        this.name = name;
        this.tables = tables;
        this.columns = columns;
        this.namespaces = namespaces;
        this.joinTables = joinTables;
    }

    /**
     * JPA's names, as Hibernate's default physical naming strategy keeps them; a join table is
     * {@code <owning table>_<other table>}.
     *
     * @return the strategy, named {@link #NAMING_JPA}
     */
    public static Naming jpa() {
        UnaryOperator<String> same = UnaryOperator.identity();
        return new Naming(NAMING_JPA, same, same, same, (owner, attribute, target) -> owner + "_" + target);
    }

    /**
     * Spring Boot's: every name in snake case ({@link #snakeCase}); a join table is {@code <owning table>_<attribute>}.
     *
     * @return the strategy, named {@link #NAMING_SPRING_BOOT}
     */
    public static Naming springBoot() {
        UnaryOperator<String> snake = Naming::snakeCase;
        JoinTableNaming joinTables = (owner, attribute, target) -> owner + "_" + attribute;
        return new Naming(NAMING_SPRING_BOOT, snake, snake, snake, joinTables);
    }

    /**
     * The strategy {@code inputs.naming} names: {@link #NAMING_JPA} (the default) or {@link #NAMING_SPRING_BOOT}.
     *
     * @param value {@code inputs.naming}, or null when the definition doesn't give it
     * @return the strategy
     * @throws ExtractorFailedException it names neither
     */
    public static Naming fromInput(JsonValue value) {
        if (value == null || JsonString.of(NAMING_JPA).equals(value)) {
            return jpa();
        } else if (JsonString.of(NAMING_SPRING_BOOT).equals(value)) {
            return springBoot();
        } else {
            throw Extractor.fail(
                    "inputs.naming isn't a naming strategy: set it to " + NAMING_JPA + " or " + NAMING_SPRING_BOOT,
                    Diagnostic.of("inputs.naming must be \"" + NAMING_JPA + "\" or \"" + NAMING_SPRING_BOOT + "\""));
        }
    }

    /**
     * {@code orderLine} as {@code order_line}, as Hibernate's snake-case strategy converts it: dots become underscores,
     * an underscore goes before an uppercase letter between lowercase letters or digits, and the result is lowercased.
     *
     * @param name the name
     * @return the name in snake case
     */
    public static String snakeCase(String name) {
        int[] chars = name.replace(".", "_").codePoints().toArray();
        StringBuilder result = new StringBuilder();
        for (int index = 0; index < chars.length; index++) {
            boolean inside = index > 0 && index + 1 < chars.length;
            if (inside && underscoreBefore(chars[index - 1], chars[index], chars[index + 1])) {
                result.append('_');
            }
            result.appendCodePoint(chars[index]);
        }
        return Text.lowercase(result.toString());
    }

    private static boolean underscoreBefore(int before, int current, int after) {
        return (Character.isLowerCase(before) || Text.asciiDigit(before))
                && Character.isUpperCase(current)
                && (Character.isLowerCase(after) || Text.asciiDigit(after));
    }

    /** A name in quotes ({@code "\"Order\""} or {@code "`Order`"}), without them; null when it isn't quoted. */
    private static String unquoted(String name) {
        for (char quote : new char[] {'"', '`'}) {
            if (name.length() >= 2 && name.charAt(0) == quote && name.charAt(name.length() - 1) == quote) {
                return name.substring(1, name.length() - 1);
            }
        }
        return null;
    }

    /** {@code logical}'s physical name by {@code physical}, unless it is quoted. */
    private static String physical(String logical, UnaryOperator<String> physical) {
        String quoted = unquoted(logical);
        return quoted != null ? quoted : physical.apply(logical);
    }

    /**
     * Its name, which the extraction's {@code metadata.naming} reports.
     *
     * @return the name
     */
    public String name() {
        return name;
    }

    /**
     * This strategy named {@code name}.
     *
     * @param name the name {@code metadata.naming} reports
     * @return the new strategy
     */
    public Naming named(String name) {
        return new Naming(Objects.requireNonNull(name, "name"), tables, columns, namespaces, joinTables);
    }

    /**
     * This strategy with each table's physical name by {@code table}, from its logical name: {@code @Table}'s, a join
     * or collection table's, else the entity name.
     *
     * @param table the physical name of a logical one
     * @return the new strategy
     */
    public Naming tables(UnaryOperator<String> table) {
        return new Naming(name, Objects.requireNonNull(table, "table"), columns, namespaces, joinTables);
    }

    /**
     * This strategy with each column's physical name by {@code column}.
     *
     * @param column the physical name of a logical one
     * @return the new strategy
     */
    public Naming columns(UnaryOperator<String> column) {
        return new Naming(name, tables, Objects.requireNonNull(column, "column"), namespaces, joinTables);
    }

    /**
     * This strategy with each schema's and catalog's physical name by {@code namespace}.
     *
     * @param namespace the physical name of a logical one
     * @return the new strategy
     */
    public Naming namespaces(UnaryOperator<String> namespace) {
        return new Naming(name, tables, columns, Objects.requireNonNull(namespace, "namespace"), joinTables);
    }

    /**
     * This strategy with a join table's implicit name by {@code joinTable}, from the owning table's and the other
     * table's physical names and the owning attribute's, as Hibernate's implicit naming strategy names it. Its physical
     * name is then the strategy's table name for it ({@link #joinTable}).
     *
     * @param joinTable the implicit name of a join table
     * @return the new strategy
     */
    public Naming joinTables(JoinTableNaming joinTable) {
        return new Naming(name, tables, columns, namespaces, Objects.requireNonNull(joinTable, "joinTable"));
    }

    /**
     * A table's physical name.
     *
     * @param logical its logical name
     * @return its physical name: the strategy's, or a quoted name as written
     */
    public String table(String logical) {
        return physical(logical, tables);
    }

    /**
     * A column's physical name.
     *
     * @param logical its logical name
     * @return its physical name: the strategy's, or a quoted name as written
     */
    public String column(String logical) {
        return physical(logical, columns);
    }

    /**
     * A schema's or catalog's physical name.
     *
     * @param logical its logical name
     * @return its physical name: the strategy's, or a quoted name as written
     */
    public String namespace(String logical) {
        return physical(logical, namespaces);
    }

    /**
     * A join table's default physical name: the strategy's table name ({@link #table}) for its implicit name, as
     * Hibernate applies a physical naming strategy to every table. The implicit name is built from the owning and other
     * tables' physical names, so a strategy that prefixes table names prefixes a join table's again
     * ({@code shop_shop_order_shop_product}), as Hibernate does.
     *
     * @param owner the owning table's physical name
     * @param attribute the owning attribute's name
     * @param target the other table's physical name
     * @return the join table's physical name
     */
    public String joinTable(String owner, String attribute, String target) {
        return table(joinTables.name(owner, attribute, target));
    }
}
