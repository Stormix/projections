package org.springframework.context;

/** Stand-in: starts and stops what the context runs, such as its web server. */
public interface LifecycleProcessor extends Lifecycle {
    void onRefresh();

    void onClose();
}
