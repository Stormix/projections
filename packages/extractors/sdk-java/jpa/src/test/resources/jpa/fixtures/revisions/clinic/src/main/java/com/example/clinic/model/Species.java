package com.example.clinic.model;

import jakarta.persistence.Entity;
import jakarta.persistence.Table;

@Entity
@Table(name = "species")
public class Species extends NamedEntity {
}
