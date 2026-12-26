package com.example.clinic.model;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;

@Embeddable
public class Address {

    private String street;

    private String town;

    @Column(name = "postal_code", length = 10)
    private String postalCode;
}
