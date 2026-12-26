package com.example.clinic;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;

/** A test source set's entity, which discovery leaves out. */
@Entity
public class FixtureEntity {

    @Id
    private Long id;
}
