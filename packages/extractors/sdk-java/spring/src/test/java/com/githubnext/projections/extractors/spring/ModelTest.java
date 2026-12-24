package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;

import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import java.util.List;

/** The bean model reads the helper's JSON with the helper's defaults, and the container finds its beans by name. */
public final class ModelTest {
    private static Bean bean(String json) {
        return Bean.of((JsonObject) Json.parse(json));
    }

    @Test
    void whatTheHelperLeavesOutReadsAsItsDefault() {
        Bean bare = bean("{\"name\":\"clock\",\"registrationKind\":\"instance\"}");
        assertEqual("singleton", bare.scope());
        assertEqual(List.of(), bare.aliases());
        assertEqual(List.of(), bare.dependencies());
        assertEqual(false, bare.proxied());
        Definition definition = bean("{\"definition\":{}}").definition();
        assertEqual(true, definition.autowireCandidate());
        assertEqual("application", definition.role());
        assertEqual(false, definition.primary());
        assertEqual("singleton", bean("{\"definition\":{\"scope\":\"\"}}").scope());
    }

    @Test
    void composingNeverChangesTheModel() {
        BeanModel model = Fixtures.model("gradle.json");
        String before = model.json().toString();
        int beans = model.beans().size();
        // A convention that removes every bean, then the built-in, over the same model.
        Pipeline<Container> removing = SpringDi.defaults()
                .before(SpringDi.STAGE_SELECT, new Stage<>("team:none", container -> container.model().beans().clear()));
        assertEqual(List.of(), SpringDi.compose(model, removing).entities());
        assertEqual(beans, model.beans().size());
        assertEqual(before, model.json().toString());
        assertEqual(
                Json.write(SpringDi.compose(Fixtures.model("gradle.json"), SpringDi.defaults()).json()),
                Json.write(SpringDi.compose(model, SpringDi.defaults()).json()));
    }

    @Test
    void aScopeIsALifetime() {
        assertEqual("singleton", Bean.lifetime("application"));
        assertEqual("transient", Bean.lifetime("prototype"));
        assertEqual("scoped", Bean.lifetime("session"));
        assertEqual("scoped", bean("{\"definition\":{\"scope\":\"tenant\"}}").lifetime());
    }

    @Test
    void annotationsAreFoundOnTheClassAndTheFactoryMethod() {
        Bean bean = bean("{\"annotations\":[{\"type\":\"com.example.UseCase\",\"distance\":1,\"attributes\":{\"context\":\"refunds\",\"value\":\"\"}}],"
                + "\"factoryMethod\":{\"declaringClass\":\"com.example.Config\",\"name\":\"gateway\",\"parameterTypes\":[\"Clock\",\"Repository\"],"
                + "\"annotations\":[{\"type\":\"com.example.RemoteClient\",\"attributes\":{\"service\":\"fx-rates\"}}]}}");
        Annotation useCase = bean.annotation("com.example.UseCase");
        assertEqual(1L, useCase.distance());
        assertEqual("refunds", useCase.text("context"));
        assertEqual(null, useCase.text("value"));
        assertEqual(null, bean.annotation("com.example.RemoteClient"));
        assertEqual("fx-rates", bean.factoryAnnotation("com.example.RemoteClient").text("service"));
        assertEqual(0L, bean.factoryAnnotation("com.example.RemoteClient").distance());
        assertEqual("com.example.Config#gateway(Clock,Repository)", bean.factoryMethod().signature());
    }

    @Test
    void aBeanIsTheApplicationsWhenItsDefiningClassIsInOneOfItsPackages() {
        Container container = new Container(Fixtures.model("branches.json"));
        assertEqual(Origin.APPLICATION, container.origin(container.bean("checkout")));
        // com.example.shopping isn't inside com.example.shop.
        assertEqual(Origin.FRAMEWORK, container.origin(container.bean("cardHandler")));
        assertEqual(Origin.FRAMEWORK, container.origin(container.bean("audit")));
    }

    @Test
    void aBeanAStageMovedIsStillFoundByName() {
        Container container = new Container(Fixtures.model("branches.json"));
        List<Bean> beans = container.model().beans();
        java.util.Collections.reverse(beans);
        beans.removeIf(bean -> bean.name().equals("audit"));
        assertEqual("checkout", container.bean("checkout").name());
        assertEqual(null, container.bean("audit"));
    }
}
