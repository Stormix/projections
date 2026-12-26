package com.example.clinic.billing;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.Table;

@Entity
@Table(name = "card_payments")
public class CardPayment extends Payment {

    @Column(name = "last_four", length = 4, nullable = false)
    private String lastFour;
}
