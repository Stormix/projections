// Package rollout is the service's own flag system, with no SDK: the extractor knows its check only from
// inputs.flagChecks.
package rollout

import "context"

// Flags holds which flags are on.
type Flags struct{ on map[string]bool }

// Enabled reports whether the flag named key is on for the request; a context comes first and attributes follow it.
func (f *Flags) Enabled(ctx context.Context, key string, attributes ...string) bool {
	_ = ctx
	_ = attributes
	return f.on[key]
}
