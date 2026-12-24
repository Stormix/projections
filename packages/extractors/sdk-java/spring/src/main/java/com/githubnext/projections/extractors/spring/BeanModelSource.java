package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Request;

/**
 * Where a composition's bean model comes from, when the definition gives no snapshot: the application's beans as the
 * helper reads them from its own bean factory. {@link SpringDi#extract} reads the model with it once the inputs are
 * read and checked, then runs the composition's stages over it.
 *
 * <pre>{@code
 * BeanModelSource pinned = (request, options) ->
 *         request.subjectExists(options.project()) ? BeanModel.of((JsonObject) Json.parse(saved)) : null;
 * }</pre>
 */
@FunctionalInterface
public interface BeanModelSource {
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
