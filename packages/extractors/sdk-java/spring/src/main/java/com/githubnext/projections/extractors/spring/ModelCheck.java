package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.function.BiConsumer;

/**
 * That a bean model the helper wrote is this library's: each field the model needs is there, and each field has its
 * type. A field the model has a default for may be left out, and one it can do without may also be null; fields it
 * doesn't know are kept.
 */
final class ModelCheck {
    private ModelCheck() {}

    /** {@code value}, the helper's model, once it is this library's; else fails saying which field isn't. */
    static BeanModel checked(JsonValue value) {
        JsonObject model = object(value, "The bean model");
        optional(model, "springFramework", "The bean model", ModelCheck::string);
        optional(model, "springBoot", "The bean model", ModelCheck::string);
        required(model, "mainClass", "The bean model", ModelCheck::string);
        required(model, "applicationPackages", "The bean model", ModelCheck::strings);
        defaulted(model, "uninitialized", "The bean model", ModelCheck::strings);
        required(model, "beans", "The bean model", (beans, at) -> each(beans, at, ModelCheck::bean));
        return BeanModel.of(model);
    }

    private static void bean(JsonValue value, String at) {
        JsonObject bean = object(value, at);
        required(bean, "name", at, ModelCheck::string);
        defaulted(bean, "aliases", at, ModelCheck::strings);
        optional(bean, "type", at, ModelCheck::string);
        required(bean, "registrationKind", at, ModelCheck::string);
        optional(bean, "implementation", at, (implementation, place) -> {
            JsonObject object = object(implementation, place);
            required(object, "type", place, ModelCheck::string);
            required(object, "label", place, ModelCheck::string);
        });
        optional(bean, "factoryMethod", at, (method, place) -> {
            JsonObject object = object(method, place);
            required(object, "declaringClass", place, ModelCheck::string);
            required(object, "name", place, ModelCheck::string);
            defaulted(object, "parameterTypes", place, ModelCheck::strings);
            defaulted(object, "annotations", place, (annotations, list) -> each(annotations, list, ModelCheck::annotation));
        });
        optional(bean, "definition", at, ModelCheck::definition);
        defaulted(bean, "proxied", at, ModelCheck::bool);
        optional(bean, "definingClass", at, ModelCheck::string);
        defaulted(bean, "annotations", at, (annotations, list) -> each(annotations, list, ModelCheck::annotation));
        defaulted(bean, "dependencies", at, (dependencies, list) -> each(dependencies, list, ModelCheck::dependency));
    }

    private static void definition(JsonValue value, String at) {
        JsonObject definition = object(value, at);
        optional(definition, "scope", at, ModelCheck::string);
        for (String flag : new String[] {"primary", "fallback", "lazy", "autowireCandidate"}) {
            defaulted(definition, flag, at, ModelCheck::bool);
        }
        for (String list : new String[] {"qualifiers", "initializedAfter", "conditions"}) {
            defaulted(definition, list, at, ModelCheck::strings);
        }
        defaulted(definition, "role", at, ModelCheck::string);
    }

    private static void annotation(JsonValue value, String at) {
        JsonObject annotation = object(value, at);
        required(annotation, "type", at, ModelCheck::string);
        defaulted(annotation, "distance", at, (distance, place) -> {
            if (!(distance instanceof JsonNumber number) || !number.isLong() || number.longValue() < 0) {
                throw new IllegalArgumentException(place + " must be a whole number, 0 or more");
            }
        });
        defaulted(annotation, "attributes", at, ModelCheck::object);
    }

    private static void dependency(JsonValue value, String at) {
        JsonObject dependency = object(value, at);
        for (String text : new String[] {"point", "injection", "requestedType", "confidence"}) {
            required(dependency, text, at, ModelCheck::string);
        }
        optional(dependency, "parameter", at, ModelCheck::string);
        optional(dependency, "qualifier", at, ModelCheck::string);
        for (String flag : new String[] {"optional", "collection", "lazy"}) {
            defaulted(dependency, flag, at, ModelCheck::bool);
        }
        required(dependency, "targets", at, ModelCheck::strings);
    }

    /** The field {@code name}, which must be there and not null, checked with {@code check}. */
    private static void required(JsonObject object, String name, String at, BiConsumer<JsonValue, String> check) {
        JsonValue value = object.get(name);
        if (value == null) {
            throw new IllegalArgumentException(at + " has no " + name);
        }
        check.accept(value, at + "." + name);
    }

    /** The field {@code name}, which has a default when it's left out, checked with {@code check} when it's there. */
    private static void defaulted(JsonObject object, String name, String at, BiConsumer<JsonValue, String> check) {
        JsonValue value = object.get(name);
        if (value != null) {
            check.accept(value, at + "." + name);
        }
    }

    /** The field {@code name}, which may be left out or null, checked with {@code check} when it's something else. */
    private static void optional(JsonObject object, String name, String at, BiConsumer<JsonValue, String> check) {
        JsonValue value = object.get(name);
        if (value != null && value != JsonNull.NULL) {
            check.accept(value, at + "." + name);
        }
    }

    private static JsonObject object(JsonValue value, String at) {
        if (value instanceof JsonObject object) {
            return object;
        }
        throw new IllegalArgumentException(at + " must be an object");
    }

    private static void each(JsonValue value, String at, BiConsumer<JsonValue, String> check) {
        if (!(value instanceof JsonArray array)) {
            throw new IllegalArgumentException(at + " must be an array");
        }
        for (int index = 0; index < array.size(); index++) {
            check.accept(array.get(index), at + "[" + index + "]");
        }
    }

    private static void strings(JsonValue value, String at) {
        each(value, at, ModelCheck::string);
    }

    private static void string(JsonValue value, String at) {
        if (!(value instanceof JsonString)) {
            throw new IllegalArgumentException(at + " must be a string");
        }
    }

    private static void bool(JsonValue value, String at) {
        if (!(value instanceof JsonBoolean)) {
            throw new IllegalArgumentException(at + " must be a boolean");
        }
    }
}
