package com.githubnext.projections.extractors.jpa;

/** How a join table is named by default, from its owning table, the owning attribute and the other table. */
@FunctionalInterface
public interface JoinTableNaming {
    /**
     * A join table's implicit name.
     *
     * @param owner the owning table's physical name
     * @param attribute the owning attribute's name
     * @param target the other table's physical name
     * @return the implicit name, which the strategy's table naming then names
     */
    String name(String owner, String attribute, String target);
}
