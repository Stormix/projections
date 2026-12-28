package org.springframework.boot.web.servlet.context;

import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.context.support.AbstractApplicationContext;
import org.springframework.web.context.WebApplicationContext;

/** Stand-in: a servlet web context, with a bean factory of its own. */
public class ServletWebServerApplicationContext extends AbstractApplicationContext implements WebApplicationContext {
    public ServletWebServerApplicationContext() {
        super(new DefaultListableBeanFactory());
    }
}
