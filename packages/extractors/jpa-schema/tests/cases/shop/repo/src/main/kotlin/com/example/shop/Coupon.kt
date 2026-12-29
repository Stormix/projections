package com.example.shop

import jakarta.persistence.Entity
import jakarta.persistence.Id

@Entity
class Coupon(@Id var code: String = "", var percentOff: Int = 0)
