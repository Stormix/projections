
        package shop
        import jakarta.persistence.*
        const val PREFIX = "app_"
        @Entity @Table(name = Order.TABLE) class Order(@Id val id: Long = 0) {
            companion object Names { const val TABLE = "${PREFIX}orders" }
        }
        @Entity @Table(name = "$PREFIX${'$'}lines") class Line(@Id val id: Long = 0, @Column(name = "${PREFIX.lowercase()}x") val x: String = "")
    