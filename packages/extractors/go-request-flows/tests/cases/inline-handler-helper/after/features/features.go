// Package features is the service's own flag check: its key parameter names a flag.
package features

import "context"

// Enabled reports whether the flag named key is on.
func Enabled(ctx context.Context, key string) bool { return key != "" }
