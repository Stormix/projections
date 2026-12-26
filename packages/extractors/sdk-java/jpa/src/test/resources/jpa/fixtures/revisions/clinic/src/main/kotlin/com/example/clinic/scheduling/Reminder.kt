package com.example.clinic.scheduling

import jakarta.persistence.Column
import jakarta.persistence.DiscriminatorColumn
import jakarta.persistence.DiscriminatorValue
import jakarta.persistence.Entity
import jakarta.persistence.GeneratedValue
import jakarta.persistence.Id
import jakarta.persistence.Inheritance
import jakarta.persistence.JoinColumn
import jakarta.persistence.OneToOne
import jakarta.persistence.Table

@Entity
@Table(name = "reminders")
@Inheritance
@DiscriminatorColumn(name = "channel", length = 10)
abstract class Reminder(
    @Id @GeneratedValue var id: Long? = null,
    @OneToOne @JoinColumn(name = "appointment_id") var appointment: Appointment? = null,
)

@Entity
@DiscriminatorValue("EMAIL")
class EmailReminder(@Column(nullable = false) var address: String = "") : Reminder()

@Entity
@DiscriminatorValue("SMS")
class SmsReminder(var phone: String = "", var attempts: Int = 0) : Reminder()
