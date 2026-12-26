package com.example.clinic.billing;

import javax.persistence.Entity;
import javax.persistence.PrimaryKeyJoinColumn;
import javax.persistence.Table;

@Entity
@Table(name = "cash_payments")
@PrimaryKeyJoinColumn(name = "payment_id")
public class CashPayment extends Payment {

    private String drawer;
}
