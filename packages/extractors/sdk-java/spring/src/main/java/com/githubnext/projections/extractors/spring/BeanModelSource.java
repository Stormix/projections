package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Request;

/**
 * Where a composition's bean model comes from, when the definition gives no snapshot: the application's beans as the
 * helper reads them from its own bean factory ({@link #LIVE}), or a model a test or a team's own reader gives.
 * {@link SpringDi#extract} reads the model with it once the inputs are read and checked, then runs the composition's
 * stages over it.
 *
 * <pre>{@code
 * BeanModelSource pinned = (request, options) ->
 *         request.subjectExists(options.project()) ? BeanModel.of((JsonObject) Json.parse(saved)) : null;
 * }</pre>
 */
@FunctionalInterface
public interface BeanModelSource {
    /**
     * The application's own beans: the application the options select ({@link Application#read} with {@link SpringDiOptions#launch}), built with its own
     * build and run with the helper ({@link SpringDi#analyze}); none when the revision doesn't have its project.
     */
    BeanModelSource LIVE = (request, options) -> {
        Application application = Application.read(request, options.launch());
        return application == null ? null : SpringDi.analyze(request, application);
    };

    /**
     * The bean model of the application {@code options} select in the revision {@code request} examines, or null when
     * the revision doesn't have its project (before it was added), which it records with
     * {@link Request#subjectExists}: the extraction then has no beans.
     *
     * @param request the request, whose trust was checked before its inputs were read
     * @param options the definition's inputs
     * @return the model, or null
     * @throws Exception the model couldn't be read
     */
    BeanModel read(Request request, SpringDiOptions options) throws Exception;
}
