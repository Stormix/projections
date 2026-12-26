// Package auth asks a rollout function it is given whether a flag is on for a user.
package auth

import "context"

// Service authenticates requests.
type Service struct {
	rollout func(ctx context.Context, flag string, user int64) bool
}

// New makes a service that asks rollout whether a flag is on for a user.
func New(rollout func(ctx context.Context, flag string, user int64) bool) *Service {
	return &Service{rollout: rollout}
}

func (s *Service) rolloutEnabled(ctx context.Context, flag string, user int64) bool {
	return s.rollout(ctx, flag, user)
}

// Passkeys reports whether user may sign in with a passkey.
func (s *Service) Passkeys(ctx context.Context, user int64) bool {
	return s.rolloutEnabled(ctx, "passkeys", user)
}
