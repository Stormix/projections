import jakarta.persistence.*
@Entity class Counter(@Id var id: kotlin.Long = 0, var count: kotlin.Int = 0)
