<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Routes\Action;
use GitHubNext\Projections\Laravel\Routes\Group;
use GitHubNext\Projections\Laravel\Routes\Route;

/**
 * Routes: what a verb, `match`, `view`, `redirect` or `fallback` declares, and what its action runs.
 *
 * @internal
 */
trait Declarations
{
    /** What a route's action argument runs. */
    private function action(Env $env, ?Expr $expr, Group $group): Action
    {
        if ($expr === null) {
            return $group->controller === null ? Action::unknown('no action') : Action::controller($group->controller, null);
        } elseif ($expr->kind === ExprKind::Closure) {
            return Action::closure();
        }
        $classConstant = $expr->kind === ExprKind::ClassConstant && strcasecmp((string) $expr->value, 'class') === 0;
        $literal = $this->literal($env, $expr);
        if ($literal?->kind === LiteralKind::String) {
            $text = (string) $literal->value;
            if (str_contains($text, '@')) {
                [$class, $method] = explode('@', $text, 2);

                return Action::controller($this->qualify($class, $group), $method);
            } elseif ($classConstant) {
                return Action::controller($text, null);
            } elseif ($group->controller !== null) {
                return Action::controller($this->qualify($group->controller, $group), $text);
            }

            return Action::controller($this->qualify($text, $group), null);
        } elseif ($literal?->kind === LiteralKind::Array) {
            $uses = $literal->get('uses')?->toText();
            if ($uses !== null) {
                $parts = explode('@', $uses, 2);

                return Action::controller($this->qualify($parts[0], $group), $parts[1] ?? null);
            }
            $strings = $literal->strings();
            if ($strings !== null && count($strings) === 2) {
                return Action::controller(ltrim($strings[0], '\\'), $strings[1]);
            } elseif ($strings !== null && count($strings) === 1) {
                return Action::controller(ltrim($strings[0], '\\'), null);
            }
        }

        return Action::unknown($env->text($expr));
    }

    /**
     * A route declared by `method` (`get`, `match`, `view`, `redirect`, `fallback`, ...) under `group`.
     *
     * @throws Unreadable it can't be read, saying why
     */
    private function route(Env $env, string $method, Link $link, Group $group): Route
    {
        $params = match ($method) {
            'match' => ['methods', 'uri', 'action'],
            'view' => ['uri', 'view', 'data', 'status', 'headers'],
            'redirect', 'permanentredirect' => ['uri', 'destination', 'status'],
            'fallback' => ['action'],
            default => ['uri', 'action'],
        };
        $args = Chain::bind($link->args, $params) ?? throw new Unreadable('its arguments are spread or misnamed');
        $at = static function (string $name) use ($params, $args): ?Expr {
            $index = array_search($name, $params, true);

            return $index === false ? null : $args[$index];
        };
        $uri = $method === 'fallback' ? '{fallback}' : ($this->string($env, $at('uri')) ?? throw new Unreadable('the path is computed'));
        $verbs = $this->verbs($env, $method, $at('methods'));
        if ($method === 'view') {
            $action = Action::view($this->string($env, $at('view')) ?? throw new Unreadable('the view is computed'));
        } elseif ($method === 'redirect' || $method === 'permanentredirect') {
            $to = $this->string($env, $at('destination')) ?? throw new Unreadable('the destination is computed');
            $status = $at('status');
            if ($method === 'permanentredirect') {
                $status = self::PERMANENT_REDIRECT_STATUS;
            } elseif ($status !== null) {
                $status = $this->string($env, $status) ?? throw new Unreadable('the status is computed');
            } else {
                $status = self::REDIRECT_STATUS;
            }
            $action = Action::redirect($to, $status);
        } else {
            $action = $this->action($env, $at('action'), $group);
        }
        $route = Route::at($verbs, $uri, $action, $group, $env->path, $link->expr->line);
        // An action array may name the route and its middleware too: `['uses' => ..., 'as' => ..., 'middleware' => ...]`.
        $array = $at('action') === null ? null : $this->literal($env, $at('action'));
        if ($array?->kind === LiteralKind::Array) {
            $middleware = $array->get('middleware');
            if ($middleware !== null) {
                array_push($route->middleware, ...($middleware->strings() ?? throw new Unreadable("the action's middleware is computed")));
            }
            $name = $array->get('as')?->toText();
            if ($name !== null) {
                $route->addName($name);
            }
        }
        if ($method === 'fallback') {
            $route->wheres['fallback'] = '.*';
            $route->options[] = 'fallback';
        }

        return $route;
    }

    /**
     * The verbs a route `method` declares: `match`'s methods, uppercased with `HEAD` after `GET`; `GET` and `HEAD`;
     * `ANY`; or the verb itself.
     *
     * @return list<string>
     *
     * @throws Unreadable `match`'s methods are computed
     */
    private function verbs(Env $env, string $method, ?Expr $methods): array
    {
        if ($method === 'match') {
            $listed = ($methods === null ? null : $this->literal($env, $methods)?->strings()) ?? throw new Unreadable('the methods are computed');
            $verbs = array_map('strtoupper', $listed);
            $get = array_search('GET', $verbs, true);
            if ($get !== false && !in_array('HEAD', $verbs, true)) {
                array_splice($verbs, $get + 1, 0, ['HEAD']);
            }

            return $verbs;
        } elseif ($method === 'get' || $method === 'view' || $method === 'fallback') {
            return ['GET', 'HEAD'];
        } elseif ($method === 'any' || $method === 'redirect' || $method === 'permanentredirect') {
            return ['ANY'];
        }

        return [strtoupper($method)];
    }

    /**
     * Parameter names a `where*` helper constrains: one or a list.
     *
     * @return list<string>|null
     */
    private function parameters(Env $env, ?Expr $expr): ?array
    {
        return $expr === null ? null : $this->literal($env, $expr)?->strings();
    }
}
