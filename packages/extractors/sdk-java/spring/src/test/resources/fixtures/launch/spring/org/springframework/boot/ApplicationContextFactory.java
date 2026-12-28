package org.springframework.boot;

import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;

/** Stand-in: makes the context for the application's web type. */
@FunctionalInterface
public interface ApplicationContextFactory {
    ApplicationContextFactory DEFAULT = type -> type == WebApplicationType.SERVLET
            ? new ServletWebServerApplicationContext()
            : new AnnotationConfigApplicationContext();

    ConfigurableApplicationContext create(WebApplicationType type);
}
