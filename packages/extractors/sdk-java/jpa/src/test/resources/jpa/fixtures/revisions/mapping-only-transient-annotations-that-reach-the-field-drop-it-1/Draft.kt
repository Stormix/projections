
        import jakarta.persistence.Entity
        import jakarta.persistence.Id
        import jakarta.persistence.Transient as NotStored
        @Entity class Draft(@Id val id: Long = 0) {
            @NotStored var cache: String? = null
            @Transient var scratch: String? = null
            @get:NotStored var shown: String? = null
            var count = 1 + 2
            var label = "a" + 1
            var ratio = 1 + 2.5
        }