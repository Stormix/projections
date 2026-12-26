package com.example.clinic.model;

import java.math.BigDecimal;
import java.time.LocalDate;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Lob;
import jakarta.persistence.Table;

@Entity
@Table(name = "checkups")
public class Checkup extends BaseEntity {

    @Column(name = "checkup_date")
    private LocalDate date = LocalDate.now();

    private String description;

    @Lob
    private String notes;

    @Column(precision = 8, scale = 2)
    private BigDecimal fee;

    private boolean followUp;
}
