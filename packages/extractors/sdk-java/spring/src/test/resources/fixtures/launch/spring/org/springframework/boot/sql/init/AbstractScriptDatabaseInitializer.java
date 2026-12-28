package org.springframework.boot.sql.init;

import org.springframework.beans.factory.InitializingBean;

/** Stand-in: Spring Boot's SQL scripts, which change the database when they are initialized. */
public abstract class AbstractScriptDatabaseInitializer implements InitializingBean {
    @Override
    public void afterPropertiesSet() {
        System.setProperty("stand-in.migrated", "true");
    }
}
