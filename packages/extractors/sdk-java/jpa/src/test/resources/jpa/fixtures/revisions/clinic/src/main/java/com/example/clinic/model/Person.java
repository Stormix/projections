package com.example.clinic.model;

import jakarta.persistence.Column;
import jakarta.persistence.MappedSuperclass;
import jakarta.validation.constraints.NotNull;

@MappedSuperclass
public abstract class Person extends BaseEntity {

    @Column(name = "given_name")
    @NotNull
    protected String givenName;

    @Column(name = "family_name", nullable = false)
    protected String familyName;
}
