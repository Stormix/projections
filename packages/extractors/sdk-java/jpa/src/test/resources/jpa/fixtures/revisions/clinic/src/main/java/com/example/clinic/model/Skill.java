package com.example.clinic.model;

import java.util.Set;

import jakarta.persistence.Entity;
import jakarta.persistence.ManyToMany;
import jakarta.persistence.Table;

@Entity
@Table(name = "skills")
public class Skill extends NamedEntity {

    @ManyToMany(mappedBy = "skills")
    private Set<Clinician> clinicians;
}
