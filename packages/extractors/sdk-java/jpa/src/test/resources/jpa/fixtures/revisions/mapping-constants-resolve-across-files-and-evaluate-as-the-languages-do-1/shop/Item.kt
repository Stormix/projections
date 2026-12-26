package shop
import jakarta.persistence.*
@Entity @Table(name = "i" + (WIDE + 1)) class Item(@Id val id: Long = 0)
