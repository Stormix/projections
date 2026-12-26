// Package features evaluates the service's feature flags.
package features

import (
	"context"

	"github.com/open-feature/go-sdk/openfeature"
)

var client = openfeature.NewClient("checkout")

// Enabled reports whether the flag named key is on.
func Enabled(ctx context.Context, key string) bool {
	on, _ := client.BooleanValue(ctx, key, false, openfeature.EvaluationContext{})
	return on
}

// Variant is the variant of the experiment a request's path names; the fallback is "control".
func Variant(ctx context.Context, path string) string {
	value, _ := client.StringValue(ctx, "experiment-"+path, "control", openfeature.EvaluationContext{})
	return value
}
