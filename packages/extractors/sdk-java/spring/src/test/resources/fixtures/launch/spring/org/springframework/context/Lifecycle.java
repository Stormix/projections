package org.springframework.context;

/** Stand-in: something the context starts and stops. */
public interface Lifecycle {
    void start();

    void stop();

    boolean isRunning();
}
