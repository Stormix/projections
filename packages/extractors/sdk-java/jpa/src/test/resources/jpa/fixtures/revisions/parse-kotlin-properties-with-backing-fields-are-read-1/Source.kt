@file:JvmName("Model")
        package a.b
        import jakarta.persistence.Entity as JpaEntity
        const val PREFIX = "app_"
        @JpaEntity
        data class Owner @Inject constructor(
            @Id @GeneratedValue var id: Long? = null,
            @field:[Column(name = "n") NotNull] val name: String = "",
            label: String = listOf("a", "b").joinToString(),
            private vararg val tags: String,
        ) : Base(), Named by Delegate {
            var score = 0L
            lateinit var owner: Owner
            val computed: Int
                get() = 1
            val lazyValue by lazy { 1 }
            val String.extension: Int get() = length
            private var hidden: MutableList<Pet?> = mutableListOf()
                private set
            fun visit() { val local = 1 }
            init { var notAField = 2 }
            val handler = object : Runnable { override fun run() {} }
            companion object { const val TABLE = PREFIX + "owners" }
        }
        class Bare(val x: Int)
        enum class Level(val weight: Int) { LOW(1), HIGH(2); fun next() = HIGH }
        fun interface Visitor { fun visit() }
// jakarta.persistence
