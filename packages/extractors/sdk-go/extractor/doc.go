// Package extractor writes Projections extractors in Go, so an extractor handles none of the protocol's JSON:
// [ReadRequest] reads the extractor request on stdin, with accessors such as [Request.Root] and [Request.Inputs], and
// [Result] writes the extraction to stdout with the protocol's fields filled in and its items sorted. [Run] does both
// around your function. For extractors that write generated values, [NewBasis] records what a value was generated
// from, [BasisDigest] names it, and [LoadGenerations] reuses a value the runner's generation store already holds for
// the same declared path and basis, so equal inputs give byte-identical text. An api/v0 extractor writes a
// declaration's signature and written form together with [Written].
//
// It is the Go counterpart of @githubnext/projections-sdk/extractor and the projections-extractor-sdk crate, and uses
// only the standard library. See the module's README for a complete extractor.
package extractor
