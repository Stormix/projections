<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The environment a tool runs with, and the definition's settings for its tools: the most it may write to stdout, and
 * the variables it is granted (`execution`).
 *
 * @internal
 */
final class ToolEnvironment
{
    /**
     * The variables every tool's base environment copies from the extractor's environment when it has them: the search
     * path, the Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the
     * runner gives every extractor, and on Windows the machine's locations and settings the runner gives every extractor
     * and the empty stand-ins for the user's data folders it gives one unless the definition grants the real ones, and
     * the ecosystems' offline variables the runner sets.
     */
    private const array BASE = [
        'PATH',
        'SystemRoot',
        'TMPDIR',
        'TMP',
        'TEMP',
        'GOCACHE',
        'GOMODCACHE',
        'CARGO_TARGET_DIR',
        'PROJECTIONS_TOOLCHAIN_CACHES',
        'SystemDrive',
        'windir',
        'ProgramFiles',
        'ProgramFiles(x86)',
        'ProgramW6432',
        'CommonProgramFiles',
        'CommonProgramFiles(x86)',
        'CommonProgramW6432',
        'ProgramData',
        'ALLUSERSPROFILE',
        'PROCESSOR_ARCHITECTURE',
        'PROCESSOR_ARCHITEW6432',
        'PATHEXT',
        'ComSpec',
        'NUMBER_OF_PROCESSORS',
        'OS',
        'APPDATA',
        'LOCALAPPDATA',
        // Set only offline (--offline), by the runner, so the tools an extractor runs download nothing where they can.
        'CARGO_NET_OFFLINE',
        'GOPROXY',
        'GONOPROXY',
        'npm_config_offline',
        'YARN_ENABLE_OFFLINE_MODE',
        'PIP_NO_INDEX',
        'UV_OFFLINE',
        'COMPOSER_DISABLE_NETWORK',
        'MAVEN_ARGS',
        'GIT_NO_LAZY_FETCH',
    ];

    private function __construct() {}

    /**
     * The base environment (a UTF-8 locale, UTC, and `BASE`) plus each of `names` this process has, with this
     * process's values.
     *
     * @param iterable<string> $names
     *
     * @return array<string, string>
     */
    public static function of(iterable $names): array
    {
        $environment = ['LANG' => 'C.UTF-8', 'LC_ALL' => 'C.UTF-8', 'TZ' => 'UTC'];
        foreach ([...self::BASE, ...$names] as $name) {
            $value = getenv($name);
            if ($value !== false) {
                $environment[$name] = $value;
            }
        }

        return $environment;
    }

    /** The definition's `execution` settings, as a decoded JSON object's fields. */
    private static function execution(object $definition): array
    {
        return Json::fields($definition->execution ?? null);
    }

    /**
     * The most a tool may write to stdout: the definition's `execution.maxOutputBytes`, `Contract::DEFAULT_STDOUT`
     * unless it says otherwise, never more than `Contract::MAX_STDOUT`.
     */
    public static function maxOutput(object $definition): int
    {
        $limit = self::execution($definition)['maxOutputBytes'] ?? null;

        return is_int($limit) ? min(max($limit, 1), Contract::MAX_STDOUT) : Contract::DEFAULT_STDOUT;
    }

    /**
     * The names of the environment variables the definition grants its tools (`execution.environment`).
     *
     * @return list<string>
     *
     * @throws \UnexpectedValueException `execution.environment` isn't an array of names
     */
    public static function granted(object $definition): array
    {
        $granted = self::execution($definition)['environment'] ?? null;
        if ($granted === null) {
            return [];
        }
        if (!is_array($granted) || !array_is_list($granted) || array_filter($granted, 'is_string') !== $granted) {
            throw new \UnexpectedValueException("The definition's execution.environment must be an array of variable names");
        }

        return $granted;
    }
}
