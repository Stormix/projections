//go:build !unix

package extractor

// nonblocking is no flag where opening a file never waits on a writer.
const nonblocking = 0
