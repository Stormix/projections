package projections.spring;

import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.FactoryBean;
import org.springframework.beans.factory.annotation.AnnotatedBeanDefinition;
import org.springframework.beans.factory.config.BeanDefinition;

/**
 * A bean's registration facts: its names, contract, kind, implementation, @Bean method, definition and the annotations
 * the extractor's stages read conventions from. The stages ({@code src/container.rs}) draw its service, registration
 * and implementation entities.
 */
final class Registration {
    private final Composition composition;
    private final RecordingBeanFactory factory;

    Registration(Composition composition) {
        this.composition = composition;
        this.factory = composition.factory;
    }

    Map<String, Object> facts(Composition.Bean bean) {
        BeanDefinition definition = bean.definition();
        Method method = composition.factoryMethod(definition);
        Class<?> declared = method != null ? method.getReturnType() : BeanTypes.beanClass(definition);
        Class<?> implementation = BeanTypes.implementationType(factory, bean);
        if (implementation == null && definition != null) implementation = method != null ? method.getReturnType() : BeanTypes.beanClass(definition);
        String kind;
        if (definition == null) kind = "instance";
        else if (definition.getFactoryMethodName() != null) kind = "factory-method";
        else if (declared != null && FactoryBean.class.isAssignableFrom(declared)) kind = "factory-bean";
        else if (factory.containsBeanDefinition(bean.definitionName())
            && factory.getBeanDefinition(bean.definitionName()) instanceof AnnotatedBeanDefinition) kind = "component";
        else kind = "class";
        if (declared == null || FactoryBean.class.isAssignableFrom(declared) || definition == null) declared = implementation;

        Map<String, Object> facts = new LinkedHashMap<>();
        facts.put("name", bean.name());
        facts.put("aliases", BeanTypes.sorted(Arrays.asList(factory.getAliases(bean.name()))));
        if (declared != null) facts.put("type", BeanTypes.typeName(declared));
        facts.put("registrationKind", kind);
        if (implementation != null) {
            Map<String, Object> type = new LinkedHashMap<>();
            type.put("type", BeanTypes.typeName(implementation));
            type.put("label", implementation.getSimpleName().isEmpty() ? implementation.getName() : implementation.getSimpleName());
            facts.put("implementation", type);
        }
        if (method != null) {
            Map<String, Object> factoryMethod = new LinkedHashMap<>();
            factoryMethod.put("declaringClass", method.getDeclaringClass().getName());
            factoryMethod.put("name", method.getName());
            factoryMethod.put("parameterTypes", Arrays.stream(method.getParameterTypes()).map(Class::getSimpleName).toList());
            factoryMethod.put("annotations", Annotations.of(method));
            facts.put("factoryMethod", factoryMethod);
        }
        if (definition != null) facts.put("definition", DefinitionFacts.of(definition, method, composition.conditions));
        facts.put("proxied", bean.proxied());
        Class<?> defining = composition.definingClass(bean);
        if (defining != null) facts.put("definingClass", defining.getName());
        facts.put("annotations", Annotations.of(implementation));
        return facts;
    }
}
