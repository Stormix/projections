package com.example.clinic.billing;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import javax.persistence.*;

import com.example.clinic.model.Address;
import com.example.clinic.model.Guardian;

// An older module, still on javax.persistence, with the default table name.
@Entity
public class Invoice {

    public static final int TERMS_DAYS = 30;

    @Id
    @GeneratedValue(strategy = GenerationType.SEQUENCE, generator = "invoice_numbers")
    private long number;

    @Version
    private int version;

    @ManyToOne
    private Guardian payer;

    @Embedded
    @AttributeOverride(name = "town", column = @Column(name = "billing_town"))
    private Address billingAddress;

    @ElementCollection
    @CollectionTable(name = "invoice_lines", joinColumns = @JoinColumn(name = "invoice_number"))
    private List<InvoiceLine> lines = new ArrayList<>();

    @ElementCollection
    private Set<String> tags;

    @Column(columnDefinition = "text")
    private String memo;
}
