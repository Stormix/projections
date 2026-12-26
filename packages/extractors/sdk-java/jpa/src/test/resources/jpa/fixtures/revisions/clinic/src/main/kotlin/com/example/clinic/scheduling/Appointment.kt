package com.example.clinic.scheduling

import com.example.clinic.model.Animal
import com.example.clinic.model.Clinician
import jakarta.persistence.*
import java.time.Instant

/* Kotlin block comments /* nest */ and hold no annotations: @Entity */
@Entity
class Appointment {

    @Id
    @GeneratedValue
    var id: Long? = null

    @field:Column(name = "starts_at")
    lateinit var startsAt: Instant

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "room_id")
    var room: Room? = null

    @ManyToOne
    var animal: Animal? = null

    @Enumerated(EnumType.STRING)
    var status: AppointmentStatus = AppointmentStatus.BOOKED

    @ManyToMany
    var clinicians: MutableSet<Clinician> = mutableSetOf()

    val durationMinutes: Int
        get() = 30

    @Transient
    var draft = false

    companion object {
        const val MAX_PER_ROOM = 4
    }
}

enum class AppointmentStatus { BOOKED, CONFIRMED, CANCELLED }
