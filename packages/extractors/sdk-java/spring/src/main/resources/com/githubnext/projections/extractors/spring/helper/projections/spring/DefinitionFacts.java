package projections.spring;

import java.lang.annotation.Annotation;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.beans.factory.support.AbstractBeanDefinition;

/** What a bean definition declares about its registration: scope, precedence, laziness, qualifiers, ordering, role and conditions. */
final class DefinitionFacts {
    private DefinitionFacts() {}

    static Map<String, Object> of(BeanDefinition definition, Method method, Map<String, List<String>> conditions) {
        Map<String, Object> facts = new LinkedHashMap<>();
        facts.put("scope", definition.getScope());
        facts.put("primary", definition.isPrimary());
        facts.put("fallback", fallback(definition));
        facts.put("lazy", definition.isLazyInit());
        facts.put("autowireCandidate", definition.isAutowireCandidate());
        List<String> qualifiers = new ArrayList<>(BeanTypes.qualifiers(method != null ? method.getAnnotations()
            : BeanTypes.beanClass(definition) != null ? BeanTypes.beanClass(definition).getAnnotations() : new Annotation[0]));
        if (definition instanceof AbstractBeanDefinition abstractDefinition) {
            abstractDefinition.getQualifiers().forEach(qualifier -> qualifiers.add(String.valueOf(qualifier.getAttribute("value"))));
        }
        facts.put("qualifiers", BeanTypes.sorted(qualifiers));
        String[] dependsOn = definition.getDependsOn();
        facts.put("initializedAfter", BeanTypes.sorted(dependsOn == null ? List.of() : Arrays.asList(dependsOn)));
        facts.put("role", switch (definition.getRole()) {
            case BeanDefinition.ROLE_SUPPORT -> "support";
            case BeanDefinition.ROLE_INFRASTRUCTURE -> "infrastructure";
            default -> "application";
        });
        List<String> reasons = new ArrayList<>();
        if (method != null) reasons.addAll(conditions.getOrDefault(method.getDeclaringClass().getName() + "#" + method.getName(), List.of()));
        Class<?> type = method != null ? method.getDeclaringClass() : BeanTypes.beanClass(definition);
        if (type != null) reasons.addAll(conditions.getOrDefault(type.getName(), List.of()));
        facts.put("conditions", reasons);
        return facts;
    }

    private static boolean fallback(BeanDefinition definition) {
        try {
            return (boolean) definition.getClass().getMethod("isFallback").invoke(definition);
        } catch (ReflectiveOperationException error) {
            return false;
        }
    }
}
