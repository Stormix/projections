package projections.spring;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.aop.scope.ScopedProxyUtils;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.beans.factory.support.AbstractBeanDefinition;
import org.springframework.beans.factory.support.RootBeanDefinition;
import org.springframework.core.SpringVersion;
import org.springframework.util.ClassUtils;

/** The bean factory as the bean model the extractor draws: each bean's facts and what it injects. */
final class Composition {
    final RecordingBeanFactory factory;
    private final Class<?> application;
    private final List<String> packages;
    final Map<String, List<String>> conditions;

    record Bean(String name, String definitionName, BeanDefinition definition, boolean proxied) {}

    record Dependency(String bean, String point, String injection, String parameter, String requestedType,
            String qualifier, boolean optional, boolean collection, boolean lazy, List<String> targets, String confidence) {}

    Composition(RecordingBeanFactory factory, Class<?> application) {
        this.factory = factory;
        this.application = application;
        this.packages = BootReports.autoConfigurationPackages(application, factory);
        this.conditions = BootReports.conditions(application, factory);
    }

    /** Every bean, with a scoped proxy and its `scopedTarget.` definition folded into one. */
    private List<Bean> beans() {
        Map<String, Bean> beans = new TreeMap<>();
        for (String name : factory.getBeanDefinitionNames()) {
            if (ScopedProxyUtils.isScopedTarget(name)) continue;
            String target = ScopedProxyUtils.getTargetBeanName(name);
            boolean proxied = factory.containsBeanDefinition(target);
            String definitionName = proxied ? target : name;
            beans.put(name, new Bean(name, definitionName, factory.getMergedBeanDefinition(definitionName), proxied));
        }
        for (String name : factory.getSingletonNames()) {
            if (!beans.containsKey(name) && !ScopedProxyUtils.isScopedTarget(name) && !name.startsWith("&")) beans.put(name, new Bean(name, name, null, false));
        }
        return new ArrayList<>(beans.values());
    }

    Method factoryMethod(BeanDefinition definition) {
        if (definition == null || definition.getFactoryMethodName() == null) return null;
        if (definition instanceof RootBeanDefinition root && root.getResolvedFactoryMethod() != null) return root.getResolvedFactoryMethod();
        Class<?> owner = definition.getFactoryBeanName() != null ? factory.getType(definition.getFactoryBeanName(), false)
            : definition instanceof AbstractBeanDefinition abstractDefinition && abstractDefinition.hasBeanClass() ? abstractDefinition.getBeanClass() : null;
        if (owner == null) return null;
        return Arrays.stream(ClassUtils.getUserClass(owner).getDeclaredMethods())
            .filter(method -> method.getName().equals(definition.getFactoryMethodName()))
            .max(Comparator.comparingInt(Method::getParameterCount)).orElse(null);
    }

    /**
     * The bean model: every bean's registration facts and dependencies, and the application's facts. The extractor's
     * stages ({@code src/container.rs}) decide which beans the extraction keeps and draw them.
     */
    Map<String, Object> model() {
        List<Bean> beans = beans();
        Map<String, Bean> byName = new LinkedHashMap<>();
        for (Bean bean : beans) byName.put(bean.name(), bean);
        Map<String, List<Dependency>> dependencies = new Injections(this).dependencies(byName);
        List<Map<String, Object>> facts = new ArrayList<>();
        for (Bean bean : beans) {
            Map<String, Object> fact = new Registration(this).facts(bean);
            fact.put("dependencies", dependencies.getOrDefault(bean.name(), List.of()).stream().map(Composition::facts).toList());
            facts.add(fact);
        }
        Map<String, Object> model = new LinkedHashMap<>();
        model.put("springFramework", SpringVersion.getVersion());
        model.put("springBoot", bootVersion());
        model.put("mainClass", application.getName());
        model.put("applicationPackages", packages);
        model.put("uninitialized", new ArrayList<>(factory.uninitialized()));
        model.put("beans", facts);
        return model;
    }

    private static Map<String, Object> facts(Dependency dependency) {
        Map<String, Object> facts = new LinkedHashMap<>();
        facts.put("point", dependency.point());
        facts.put("injection", dependency.injection());
        facts.put("parameter", dependency.parameter());
        facts.put("requestedType", dependency.requestedType());
        facts.put("qualifier", dependency.qualifier());
        facts.put("optional", dependency.optional());
        facts.put("collection", dependency.collection());
        facts.put("lazy", dependency.lazy());
        facts.put("targets", dependency.targets());
        facts.put("confidence", dependency.confidence());
        return facts;
    }

    private static String bootVersion() {
        try {
            Object version = Class.forName("org.springframework.boot.SpringBootVersion").getMethod("getVersion").invoke(null);
            return version == null ? null : version.toString();
        } catch (ReflectiveOperationException error) {
            return null;
        }
    }

    /** The class that defines {@code bean}, as the application wrote it: its @Bean method's class, or its own class. */
    Class<?> definingClass(Bean bean) {
        if (bean.definition() == null) return null;
        Method method = factoryMethod(bean.definition());
        Class<?> defining = method != null ? method.getDeclaringClass() : BeanTypes.beanClass(bean.definition());
        return defining == null ? null : ClassUtils.getUserClass(defining);
    }
}
