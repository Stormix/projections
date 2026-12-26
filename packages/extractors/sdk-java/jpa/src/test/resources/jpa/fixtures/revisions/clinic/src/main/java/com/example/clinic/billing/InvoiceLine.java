package com.example.clinic.billing;

import java.math.BigDecimal;

import javax.persistence.Column;
import javax.persistence.Embeddable;

@Embeddable
public class InvoiceLine {

    private String description;

    @Column(precision = 10, scale = 2, nullable = false)
    private BigDecimal amount;

    private int quantity = 1;
}
