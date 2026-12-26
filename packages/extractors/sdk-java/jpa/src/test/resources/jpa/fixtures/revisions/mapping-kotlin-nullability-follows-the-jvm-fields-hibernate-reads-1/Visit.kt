
        import jakarta.persistence.*
        import jakarta.validation.constraints.NotNull
        @Entity class Visit(
            @Id var id: Long = 0,
            var weight: Double? = null,
            var count: Int = 0,
            var note: String = "",
            @NotNull var ignored: String? = null,
            @field:NotNull var checked: String? = null,
        ) {
            @NotNull var body: String? = null
        }