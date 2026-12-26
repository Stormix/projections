package com.example.clinic.model;

import jakarta.persistence.Column;
import jakarta.persistence.MappedSuperclass;

@MappedSuperclass
public abstract class NamedEntity extends BaseEntity {

    @Column(name = "name", length = 80)
    private String name;

    @Override
    public String toString() {
        return "named \"" + name + "\" {" + getId() + '}';
    }
}
