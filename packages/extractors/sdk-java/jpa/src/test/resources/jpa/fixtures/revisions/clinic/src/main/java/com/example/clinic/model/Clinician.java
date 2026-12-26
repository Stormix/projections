package com.example.clinic.model;

import java.util.HashSet;
import java.util.Set;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.JoinTable;
import jakarta.persistence.ManyToMany;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "clinicians", uniqueConstraints = @UniqueConstraint(name = "uk_clinicians_license", columnNames = {"license_number"}))
public class Clinician extends Person {

    @Column(name = "license_number", nullable = false)
    private String licenseNumber;

    @ManyToMany(fetch = FetchType.EAGER)
    @JoinTable(
        name = "clinician_skills",
        joinColumns = @JoinColumn(name = "clinician_id"),
        inverseJoinColumns = @JoinColumn(name = "skill_id"))
    private Set<Skill> skills = new HashSet<>();
}
