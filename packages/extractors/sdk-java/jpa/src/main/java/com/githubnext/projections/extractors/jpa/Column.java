package com.githubnext.projections.extractors.jpa;

import java.util.Objects;

/**
 * A table's column, as the mapping reads it from an attribute (or a key, join or discriminator column it adds). A stage
 * after the schema stage may change it.
 */
public final class Column {
    private String name;
    private String type;
    private String definition;
    private boolean nullable = true;
    private Long length;
    private Long precision;
    private Long scale;
    private String generated;
    private String enumerated;
    private String enumeration;
    private String defaultValue;
    private boolean version;
    private boolean lob;
    private boolean discriminator;
    private Span span;

    /**
     * A column that accepts null, with nothing else declared.
     *
     * @param name its physical name
     * @param type the Java or Kotlin type, as written
     * @param span where it is declared
     */
    public Column(String name, String type, Span span) {
        this.name = Objects.requireNonNull(name, "name");
        this.type = Objects.requireNonNull(type, "type");
        this.span = Objects.requireNonNull(span, "span");
    }

    /**
     * Its physical name.
     *
     * @return the name
     */
    public String name() {
        return name;
    }

    /**
     * Sets its physical name.
     *
     * @param value the name
     * @return this column
     */
    public Column name(String value) {
        name = Objects.requireNonNull(value, "name");
        return this;
    }

    /**
     * The Java or Kotlin type, as written.
     *
     * @return the type
     */
    public String type() {
        return type;
    }

    /**
     * Sets the type.
     *
     * @param value the type
     * @return this column
     */
    public Column type(String value) {
        type = Objects.requireNonNull(value, "type");
        return this;
    }

    /**
     * {@code @Column(columnDefinition)}, verbatim.
     *
     * @return the definition, or null
     */
    public String definition() {
        return definition;
    }

    /**
     * Sets the column definition.
     *
     * @param value the definition, or null
     * @return this column
     */
    public Column definition(String value) {
        definition = value;
        return this;
    }

    /**
     * Whether it accepts null.
     *
     * @return whether it does
     */
    public boolean nullable() {
        return nullable;
    }

    /**
     * Sets whether it accepts null.
     *
     * @param value whether it does
     * @return this column
     */
    public Column nullable(boolean value) {
        nullable = value;
        return this;
    }

    /**
     * Its length: a string's, an array's or an enum's stored by name.
     *
     * @return the length, or null
     */
    public Long length() {
        return length;
    }

    /**
     * Sets its length.
     *
     * @param value the length, or null
     * @return this column
     */
    public Column length(Long value) {
        length = value;
        return this;
    }

    /**
     * Its declared precision.
     *
     * @return the precision, or null
     */
    public Long precision() {
        return precision;
    }

    /**
     * Sets its precision.
     *
     * @param value the precision, or null
     * @return this column
     */
    public Column precision(Long value) {
        precision = value;
        return this;
    }

    /**
     * Its declared scale.
     *
     * @return the scale, or null
     */
    public Long scale() {
        return scale;
    }

    /**
     * Sets its scale.
     *
     * @param value the scale, or null
     * @return this column
     */
    public Column scale(Long value) {
        scale = value;
        return this;
    }

    /**
     * {@code @GeneratedValue}'s strategy.
     *
     * @return the strategy, or null when it isn't generated
     */
    public String generated() {
        return generated;
    }

    /**
     * Sets the generation strategy.
     *
     * @param value the strategy, or null
     * @return this column
     */
    public Column generated(String value) {
        generated = value;
        return this;
    }

    /**
     * {@code @Enumerated}'s storage of an enum, {@code ORDINAL} or {@code STRING}.
     *
     * @return the storage, or null
     */
    public String enumerated() {
        return enumerated;
    }

    /**
     * Sets the enum's storage.
     *
     * @param value the storage, or null
     * @return this column
     */
    public Column enumerated(String value) {
        enumerated = value;
        return this;
    }

    /**
     * The qualified name of the scanned enum it stores, a key of {@link Schema#enums()}.
     *
     * @return the name, or null
     */
    public String enumeration() {
        return enumeration;
    }

    /**
     * Sets the enum it stores.
     *
     * @param value the enum's qualified name, or null
     * @return this column
     */
    public Column enumeration(String value) {
        enumeration = value;
        return this;
    }

    /**
     * Hibernate's {@code @ColumnDefault}, verbatim.
     *
     * @return the default, or null
     */
    public String defaultValue() {
        return defaultValue;
    }

    /**
     * Sets the default.
     *
     * @param value the default, or null
     * @return this column
     */
    public Column defaultValue(String value) {
        defaultValue = value;
        return this;
    }

    /**
     * Whether it is the entity's {@code @Version}.
     *
     * @return whether it is
     */
    public boolean version() {
        return version;
    }

    /**
     * Sets whether it is the version.
     *
     * @param value whether it is
     * @return this column
     */
    public Column version(boolean value) {
        version = value;
        return this;
    }

    /**
     * Whether it is a {@code @Lob}.
     *
     * @return whether it is
     */
    public boolean lob() {
        return lob;
    }

    /**
     * Sets whether it is a large object.
     *
     * @param value whether it is
     * @return this column
     */
    public Column lob(boolean value) {
        lob = value;
        return this;
    }

    /**
     * Whether it is a single-table hierarchy's discriminator.
     *
     * @return whether it is
     */
    public boolean discriminator() {
        return discriminator;
    }

    /**
     * Sets whether it is the discriminator.
     *
     * @param value whether it is
     * @return this column
     */
    public Column discriminator(boolean value) {
        discriminator = value;
        return this;
    }

    /**
     * Where it is declared.
     *
     * @return the span
     */
    public Span span() {
        return span;
    }

    /**
     * Sets where it is declared.
     *
     * @param value the span
     * @return this column
     */
    public Column span(Span value) {
        span = Objects.requireNonNull(value, "span");
        return this;
    }
}
