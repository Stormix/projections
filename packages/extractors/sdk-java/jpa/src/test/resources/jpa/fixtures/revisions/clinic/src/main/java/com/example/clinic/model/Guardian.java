package com.example.clinic.model;

import java.util.ArrayList;
import java.util.List;

import jakarta.persistence.*;
import jakarta.validation.constraints.NotNull;

/*
 * A pet's guardian. The @Entity in this comment, and the one in the string
 * below, are not annotations.
 */
@Entity
@Table(name = "guardians", indexes = @Index(name = "ix_guardians_family_name", columnList = "family_name"))
public class Guardian extends Person {

    private static final String GREETING = "@Entity(name = \"NotThis\")";

    @Embedded
    private Address address;

    @Column(length = 20)
    @NotNull
    private String phone;

    @OneToMany(cascade = CascadeType.ALL, mappedBy = "guardian")
    @OrderBy("name")
    private List<Animal> animals = new ArrayList<>();

    private transient String cachedLabel;

    public List<Animal> getAnimals() {
        if (animals == null) {
            animals = new ArrayList<>();
        }
        return animals;
    }
}
