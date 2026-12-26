package com.example.clinic.model;

public enum Sex {
    FEMALE("f"),
    MALE("m"),
    UNKNOWN("?") {
        @Override
        public String toString() {
            return "unknown";
        }
    };

    private final String code;

    Sex(String code) {
        this.code = code;
    }
}
