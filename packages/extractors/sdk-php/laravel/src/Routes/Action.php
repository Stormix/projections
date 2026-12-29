<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** What a route runs: its kind and the parts that kind has. */
final readonly class Action
{
    private function __construct(
        public ActionKind $kind,
        public ?string $class = null,
        public ?string $method = null,
        public ?string $view = null,
        public ?string $to = null,
        public ?string $status = null,
        public ?string $text = null,
    ) {}

    /** A controller's `method`, or its `__invoke` when `method` is null. */
    public static function controller(string $class, ?string $method): self
    {
        return new self(ActionKind::Controller, class: $class, method: $method);
    }

    public static function closure(): self
    {
        return new self(ActionKind::Closure);
    }

    public static function view(string $view): self
    {
        return new self(ActionKind::View, view: $view);
    }

    public static function redirect(string $to, string $status): self
    {
        return new self(ActionKind::Redirect, to: $to, status: $status);
    }

    public static function health(): self
    {
        return new self(ActionKind::Health);
    }

    /** An action the reader can't name, as written. */
    public static function unknown(string $text): self
    {
        return new self(ActionKind::Unknown, text: $text);
    }

    /** As `route:list` shows it: `App\Http\Controllers\TicketController@show`, `Closure`. */
    public function shown(): string
    {
        return match ($this->kind) {
            ActionKind::Controller => $this->method === null ? (string) $this->class : "{$this->class}@{$this->method}",
            ActionKind::Closure => 'Closure',
            ActionKind::View => "view {$this->view}",
            ActionKind::Redirect => "redirect {$this->to} {$this->status}",
            ActionKind::Health => 'health check',
            ActionKind::Unknown => (string) $this->text,
        };
    }
}
