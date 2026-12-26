@Embeddable record Coordinates(double lat, double lon) { Coordinates { if (lat > 90) throw new IllegalArgumentException(); } static int count; }
// jakarta.persistence
