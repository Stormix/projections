package com.githubnext.projections.extractors.jpa;

/**
 * Where something is declared: a source file, by its place in the parsed sources, and a line.
 *
 * @param file the source's index in the parsed sources
 * @param line the line, from 1
 */
public record Span(int file, int line) {}
