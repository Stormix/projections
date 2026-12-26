package com.example

import jakarta.persistence.*

@Entity
class Tag(@Id var id: Long? = null, var name: String = "")
