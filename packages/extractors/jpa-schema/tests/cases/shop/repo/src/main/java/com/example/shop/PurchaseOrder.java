package com.example.shop;

import jakarta.persistence.*;

@Entity
@Table(name = "purchase_orders", indexes = @Index(columnList = "placedAt"))
public class PurchaseOrder {
    @Id
    @GeneratedValue
    private Long id;

    @ManyToOne(optional = false)
    private Customer customer;

    @Enumerated(EnumType.STRING)
    private Status status;

    private java.time.Instant placedAt;

    public enum Status { OPEN, PAID, SHIPPED }
}
