package com.githubnext.projections.extractors.spring.extend;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.testing.Composition;
import com.githubnext.projections.extractor.testing.Preservation;
import com.githubnext.projections.extractors.spring.Annotation;
import com.githubnext.projections.extractors.spring.Bean;
import com.githubnext.projections.extractors.spring.BeanItems;
import com.githubnext.projections.extractors.spring.BeanModel;
import com.githubnext.projections.extractors.spring.Container;
import com.githubnext.projections.extractors.spring.Fixtures;
import com.githubnext.projections.extractors.spring.SpringDi;
import com.githubnext.projections.extractors.spring.SpringDiOptions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's Spring conventions composed on
 * top of the built-in's default composition, through the public library alone, without changing the built-in. Its
 * stages are the example the README's "Extending" section shows:
 *
 * <ul>
 *   <li>{@code contexts}: the team's stereotype, {@code @UseCase(context = "refunds")} (a {@code @Service}), puts a
 *       bean's service and registration in its bounded context's {@code module}.
 *   <li>{@code remote-clients}: the company's {@code @Bean @RemoteClient(service = "fx-rates")} factory convention draws
 *       the other team's service the client calls, as a {@code remote:} entity the client's implementation
 *       {@code calls}.
 *   <li>{@code platform}: beans of the company's platform library, {@code @PlatformComponent}, are the team's own too,
 *       so the extraction keeps them as it keeps the application's. It runs before {@code select}, which keeps the
 *       beans they inject.
 * </ul>
 */
public final class ExtendTest {
    private static final String USE_CASE = "com.example.orders.house.UseCase";
    private static final String REMOTE_CLIENT = "com.example.orders.house.RemoteClient";
    private static final String PLATFORM_COMPONENT = "com.example.platform.PlatformComponent";

    /** The prefix of the IDs the conventions add, beside the built-in's {@code service:} and {@code implementation:}. */
    private static final String REMOTE_PREFIX = "remote:";

    /** {@code @UseCase(context = …)}: the bean's service and registration belong to the context's module. */
    static Stage<Container> contexts() {
        return new Stage<>("contexts", container -> {
            for (Bean bean : container.model().beans()) {
                Annotation useCase = bean.annotation(USE_CASE);
                String module = useCase == null ? null : useCase.text("context");
                if (module == null || !container.kept().contains(bean.name())) {
                    continue;
                }
                for (String id : List.of(BeanItems.serviceId(bean.name()), BeanItems.registrationId(bean.name()))) {
                    Entity entity = container.entities().get(id);
                    if (entity != null) {
                        entity.data().put("module", JsonString.of(module));
                    }
                }
            }
        });
    }

    /** {@code @Bean @RemoteClient(service = …)}: the client's implementation calls the other team's service. */
    static Stage<Container> remoteClients() {
        return new Stage<>("remote-clients", container -> {
            for (Bean bean : container.model().beans()) {
                Annotation client = bean.factoryAnnotation(REMOTE_CLIENT);
                String service = client == null ? null : client.text("service");
                if (service == null || !container.kept().contains(bean.name())) {
                    continue;
                }
                String remote = REMOTE_PREFIX + service;
                container.addEntity(new Entity()
                        .id(remote)
                        .kind("remote-service")
                        .label(service)
                        .data(new JsonObject().with("name", service)));
                String from = BeanItems.implementationId(bean.name());
                container.addRelationship(BeanItems.relationship(from + ":calls:" + remote, "calls", from, remote));
            }
        });
    }

    /**
     * {@code @PlatformComponent}: the company's platform beans are kept as the application's are, before {@code select}
     * keeps the beans the kept beans inject.
     */
    static Stage<Container> platform() {
        return new Stage<>("platform", container -> {
            for (Bean bean : container.model().beans()) {
                if (bean.annotation(PLATFORM_COMPONENT) != null) {
                    container.kept().add(bean.name());
                }
            }
        });
    }

    /** The built-in's composition, for a definition without inputs. */
    private static Pipeline<Container> builtIn() {
        return SpringDi.defaults();
    }

    /** The conventions on top of the built-in. */
    static Pipeline<Container> conventions(SpringDiOptions options) {
        return SpringDi.defaults(options)
                .before(SpringDi.STAGE_SELECT, platform())
                .after(SpringDi.STAGE_REGISTRATIONS, contexts())
                .after(SpringDi.STAGE_DEPENDENCIES, remoteClients());
    }

    /** An annotation's facts, as the helper writes them. */
    private static String annotation(String type, int distance, String attributes) {
        return "{\"type\":" + Json.quote(type) + ",\"distance\":" + distance + ",\"attributes\":" + attributes + "}";
    }

    /** A component bean of class {@code type}, with its annotations and dependencies. */
    private static JsonObject component(String name, String type, List<String> annotations, List<String> dependencies) {
        String label = type.substring(type.lastIndexOf('.') + 1);
        return (JsonObject) Json.parse("{\"name\":" + Json.quote(name) + ",\"type\":" + Json.quote(type)
                + ",\"registrationKind\":\"component\",\"implementation\":{\"type\":" + Json.quote(type) + ",\"label\":"
                + Json.quote(label) + "},\"definition\":{\"scope\":\"singleton\",\"role\":\"application\"},\"definingClass\":"
                + Json.quote(type) + ",\"annotations\":[" + String.join(",", annotations) + "],\"dependencies\":["
                + String.join(",", dependencies) + "]}");
    }

    /** A constructor dependency on the bean {@code target}, of type {@code type}, through the parameter {@code parameter}. */
    private static String injects(String parameter, String type, String target) {
        return "{\"point\":" + Json.quote("constructor:" + type) + ",\"injection\":\"constructor\",\"parameter\":"
                + Json.quote(parameter) + ",\"requestedType\":" + Json.quote(type) + ",\"targets\":[" + Json.quote(target)
                + "],\"confidence\":\"authoritative\"}";
    }

    /** The bean model of an application that follows the conventions, as the helper writes it. */
    static BeanModel model() {
        String service = annotation("org.springframework.stereotype.Service", 1, "{\"value\":\"\"}");
        String useCase = annotation(USE_CASE, 0, "{\"context\":\"refunds\",\"value\":\"\"}");
        String platform = annotation(PLATFORM_COMPONENT, 0, "{}");
        JsonObject fxRates = component("fxRates", "com.example.orders.house.FixedRates", List.of(), List.of());
        fxRates.put("type", JsonString.of("com.example.orders.house.FxRates"));
        fxRates.put("registrationKind", JsonString.of("factory-method"));
        fxRates.put("definingClass", JsonString.of("com.example.orders.house.ClientsConfiguration"));
        fxRates.put("factoryMethod", Json.parse("{\"declaringClass\":\"com.example.orders.house.ClientsConfiguration\","
                + "\"name\":\"fxRates\",\"parameterTypes\":[\"RemoteClients\"],\"annotations\":["
                + annotation("org.springframework.context.annotation.Bean", 0, "{}") + ","
                + annotation(REMOTE_CLIENT, 0, "{\"service\":\"fx-rates\"}") + "]}"));
        fxRates.put("dependencies", Json.parse("[" + injects("clients", "com.example.platform.RemoteClients", "remoteClients") + "]"));
        List<JsonValue> beans = List.of(
                fxRates,
                component("ordersService", "com.example.orders.OrdersService", List.of(service), List.of()),
                component("refundPolicy", "com.example.orders.house.RefundPolicy", List.of(useCase, service),
                        List.of(injects("rates", "com.example.orders.house.FxRates", "fxRates"))),
                component("remoteClients", "com.example.platform.RemoteClients", List.of(platform), List.of()),
                component("tracing", "com.example.platform.Tracing", List.of(platform),
                        List.of(injects("meters", "io.micrometer.core.instrument.MeterRegistry", "meterRegistry"))),
                component("meterRegistry", "io.micrometer.core.instrument.MeterRegistry", List.of(), List.of()));
        JsonObject model = (JsonObject) Json.parse("{\"springFramework\":\"7.0.10\",\"springBoot\":\"4.1.2\","
                + "\"mainClass\":\"com.example.orders.OrdersApplication\",\"applicationPackages\":[\"com.example.orders\"]}");
        model.put("beans", new com.githubnext.projections.extractor.json.JsonArray(beans));
        return BeanModel.of(model);
    }

    /** The items {@code pipeline} draws of {@link #model}, by ID. */
    private static Map<String, JsonObject> items(Pipeline<Container> pipeline) {
        Extraction extraction = SpringDi.compose(model(), pipeline);
        Map<String, JsonObject> items = new TreeMap<>();
        extraction.entities().forEach(entity -> items.put(entity.id(), entity.json()));
        extraction.relationships().forEach(relationship -> items.put(relationship.id(), relationship.json()));
        return items;
    }

    /** {@code item} without the module the stereotype adds to its data. */
    private static JsonObject withoutModule(JsonObject item) {
        JsonObject copy = item.deepCopy();
        if (copy.object("data") != null) {
            copy.object("data").remove("module");
        }
        return copy;
    }

    @Test
    void aTeamsConventionsComposeOnTheDefault() {
        Map<String, JsonObject> builtIn = items(builtIn());
        Map<String, JsonObject> extended = items(conventions(SpringDiOptions.defaults()));

        // The stereotype's bounded context.
        for (String id : List.of(BeanItems.serviceId("refundPolicy"), BeanItems.registrationId("refundPolicy"))) {
            assertEqual(null, builtIn.get(id).object("data").get("module"));
            assertEqual(JsonString.of("refunds"), extended.get(id).object("data").get("module"));
        }
        // The other team's service the client calls.
        assertTrue(!builtIn.containsKey("remote:fx-rates"), "the built-in draws no remote service");
        assertEqual("remote-service", extended.get("remote:fx-rates").string("kind"));
        JsonObject calls = extended.get("implementation:fxRates:calls:remote:fx-rates");
        assertEqual(List.of("implementation:fxRates", "remote:fx-rates"), List.of(calls.string("from"), calls.string("to")));
        // A platform bean nothing injects is kept too, with the bean it injects and its dependency on it; the one the
        // client injects is kept by the built-in already.
        String meters = "implementation:tracing:dependsOn:constructor:io.micrometer.core.instrument.MeterRegistry";
        for (String id : List.of(BeanItems.serviceId("tracing"), BeanItems.serviceId("meterRegistry"), meters)) {
            assertTrue(!builtIn.containsKey(id) && extended.containsKey(id), id);
        }
        assertTrue(builtIn.containsKey(BeanItems.serviceId("remoteClients")), "the client's platform bean");

        // Everything the built-in draws is there, as the built-in draws it, but for the context the stereotype adds;
        // and the composition is deterministic.
        Composition composition = Preservation.compose(
                () -> SpringDi.compose(model(), builtIn()),
                () -> SpringDi.compose(model(), conventions(SpringDiOptions.defaults())),
                (before, after) -> before.equals(withoutModule(after)));
        List<String> added = new ArrayList<>(extended.keySet());
        added.removeAll(builtIn.keySet());
        assertEqual(added, composition.added());
    }

    @Test
    void aCompositionNamingAStageItLacksFails() {
        IllegalStateException error = assertThrows(IllegalStateException.class, () -> builtIn().after("beans", contexts()));
        assertTrue(error.getMessage().contains("a stage after `beans`")
                && error.getMessage().contains("spring-di/select, spring-di/registrations, spring-di/dependencies, spring-di/metadata"),
                error.getMessage());
        Map<String, JsonObject> without = items(builtIn().without(SpringDi.STAGE_DEPENDENCIES));
        assertTrue(without.values().stream().noneMatch(item -> "dependsOn".equals(item.string("kind"))), "no dependency");
    }

    @Test
    void theFirstMissingStageIsReported() {
        IllegalStateException error = assertThrows(
                IllegalStateException.class, () -> builtIn().replace("nope", new Stage<>("mine", container -> {})).without("missing nope"));
        assertTrue(error.getMessage().contains("a stage in place of `nope`, which it doesn't have"), error.getMessage());
        assertTrue(!error.getMessage().contains("missing nope"), error.getMessage());
    }

    @Test
    void aStageMayReorderAndRemoveBeans() {
        Pipeline<Container> reordered = builtIn().before(SpringDi.STAGE_SELECT, new Stage<>("reorder", container -> {
            java.util.Collections.reverse(container.model().beans());
            container.model().beans().removeIf(bean -> bean.name().equals("ordersService"));
        }));
        Map<String, JsonObject> expected = items(builtIn());
        expected.keySet().removeIf(id -> id.contains("ordersService"));
        assertEqual(expected, items(reordered));
    }

    @Test
    void aMissingStageFailsBeforeAnyStageRunsOrTheModelIsRead() {
        AtomicBoolean read = new AtomicBoolean();
        AtomicBoolean ran = new AtomicBoolean();
        Request request = Request.read(Fixtures.request(Json.parse("{\"project\":\"app\"}"), true));
        IllegalStateException error = assertThrows(IllegalStateException.class, () -> SpringDi.extract(
                request,
                options -> SpringDi.defaults(options)
                        .before(SpringDi.STAGE_SELECT, new Stage<>("earlier", container -> ran.set(true)))
                        .after("beans", contexts()),
                (given, options) -> {
                    read.set(true);
                    return model();
                }));
        assertTrue(error.getMessage().contains("a stage after `beans`, which it doesn't have"), error.getMessage());
        assertTrue(!read.get() && !ran.get(), "the model was read or a stage ran");
    }
}
