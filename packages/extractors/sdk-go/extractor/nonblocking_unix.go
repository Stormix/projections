//go:build unix

package extractor

import "syscall"

// nonblocking opens a file without waiting, so a FIFO is opened, and refused, rather than waited on.
const nonblocking = syscall.O_NONBLOCK
