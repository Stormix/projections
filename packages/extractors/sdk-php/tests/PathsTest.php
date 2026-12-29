<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\ExtractorInputException;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\RepositoryPaths;
use GitHubNext\Projections\Extractor\Testing\Fixtures;

/** Reading the revision's files: within the repository and its scope, never through a link, and only its own files. */
final class PathsTest
{
    private string $root;

    public function __construct()
    {
        $this->root = sys_get_temp_dir() . '/projections-php-paths-' . bin2hex(random_bytes(6));
        mkdir("{$this->root}/app/src", 0o777, true);
        mkdir("{$this->root}/outside");
        file_put_contents("{$this->root}/app/composer.json", '{"name": "a/b"}');
        file_put_contents("{$this->root}/app/src/App.php", "<?php\n");
        file_put_contents("{$this->root}/outside/secret.txt", 'secret');
        if (PHP_OS_FAMILY !== 'Windows') {
            symlink("{$this->root}/outside", "{$this->root}/app/linked");
            symlink("{$this->root}/outside/secret.txt", "{$this->root}/app/secret.txt");
        }
    }

    public function __destruct()
    {
        $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($this->root, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($files as $file) {
            if ($file->isLink() || !$file->isDir()) {
                unlink($file->getPathname());
            } else {
                rmdir($file->getPathname());
            }
        }
        rmdir($this->root);
    }

    /**
     * A request for the project `app`, its scope `scope` when there is one, and `repository.linkFree.root` `copy` when
     * there is one.
     */
    private function request(?array $scope = null, ?string $copy = null, ?array $listed = null): Request
    {
        $listing = null;
        if ($listed !== null) {
            $listing = "{$this->root}/listing.json";
            file_put_contents($listing, Json::encode($listed));
        }
        return Request::read(Json::encode([
            'protocolVersion' => 0,
            'projection' => ['id' => 'paths', 'definition' => ['id' => 'paths']],
            'repository' => [
                'mode' => 'materialized',
                'root' => $this->root,
                'project' => 'app',
                'revision' => ['kind' => 'commit', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => false],
                ...($scope === null ? [] : ['scope' => $scope]),
                ...($copy === null ? [] : ['linkFree' => ['root' => $copy]]),
                ...($listing === null ? [] : ['files' => ['file' => $listing]]),
            ],
            'capabilities' => ['trusted' => false, 'network' => false],
        ]));
    }

    /** Whether this platform reads a revision's files from disk: only Linux says where a file it opened is. */
    private static function reads(): bool
    {
        return PHP_OS_FAMILY === 'Linux';
    }

    public function testItReadsTheProjectsFilesByTheirProjectRelativePathsOnLinuxAlone(): void
    {
        if (!self::reads()) {
            Assert::throws(ExtractorInputException::class, 'PHP on ' . PHP_OS_FAMILY . ' can\'t tell a file it opened from one a link led to…', fn () => $this->request()->readText('src/App.php'));
            return;
        }
        Assert::same("<?php\n", $this->request()->readText('./src/../src/App.php'));
        Assert::same('app/src/App.php', $this->request()->repositoryPath('src/App.php'));
        Assert::same(['composer.json', 'src/App.php'], array_values(array_diff(Fixtures::request("{$this->root}/app")->files(), ['linked', 'secret.txt'])));
    }

    public function testTheRunnersCopyWithNoLinksInItIsReadOnEveryPlatform(): void
    {
        $copy = "{$this->root}/copy";
        mkdir("{$copy}/app/src", 0o777, true);
        file_put_contents("{$copy}/app/src/App.php", "<?php // copied\n");
        $listed = ['app/composer.json', 'app/src/App.php', 'app/src/left-out.php'];
        Assert::same("<?php // copied\n", $this->request(null, $copy, $listed)->readText('src/App.php'));
        Assert::throws(
            \RuntimeException::class,
            "Not a regular file: app/src/left-out.php isn't in the runner's copy of the revision's files, which leaves out links and special files",
            fn () => $this->request(null, $copy, $listed)->readText('src/left-out.php'),
        );
        Assert::throws(
            ExtractorInputException::class,
            "The extractor read app/composer.json, outside its declared scope (app/src); declare it in the definition's scope",
            fn () => $this->request(['app/src'], $copy, $listed)->readBytes('composer.json'),
        );
        Assert::throws(ExtractorInputException::class, 'Path must stay within the repository: ../../etc/passwd', fn () => $this->request(null, $copy, $listed)->readBytes('../../etc/passwd'));
        // A file over its bound is named as the repository names it, never by the copy's path, so two copies say the same.
        $another = "{$this->root}/another";
        mkdir("{$another}/app/src", 0o777, true);
        copy("{$copy}/app/src/App.php", "{$another}/app/src/App.php");
        foreach ([$copy, $another] as $read) {
            Assert::throws(
                \RuntimeException::class,
                'Cannot read extractor input app/src/App.php: exceeds 4 bytes',
                fn () => $this->request(null, $read, $listed)->readBytes('src/App.php', 4),
            );
        }
        foreach (['copy', '\\copy', 'C:copy', ...(PHP_OS_FAMILY === 'Windows' ? [] : ['C:/copy', 'C:\\copy'])] as $relative) {
            Assert::throws(\RuntimeException::class, "The extractor request's repository.linkFree.root must be absolute, not {$relative}", fn () => $this->request(null, $relative, $listed)->readBytes('src/App.php'));
        }
        if (PHP_OS_FAMILY !== 'Windows') {
            symlink("{$this->root}/outside", "{$copy}/app/linked");
            Assert::throws(ExtractorInputException::class, 'Extractor input may not traverse symlinks: app/linked/secret.txt', fn () => $this->request(null, $copy, [...$listed, 'app/linked/secret.txt'])->readBytes('linked/secret.txt'));
        }
    }

    public function testAJunctionInTheCopyIsNeverFollowedOnWindows(): void
    {
        if (PHP_OS_FAMILY !== 'Windows') {
            return;
        }
        $copy = "{$this->root}/copy";
        mkdir("{$copy}/app", 0o777, true);
        $junction = str_replace('/', '\\', "{$copy}/app/junction");
        exec('mklink /J ' . escapeshellarg($junction) . ' ' . escapeshellarg(str_replace('/', '\\', "{$this->root}/outside")) . ' 2>&1', $output, $status);
        Assert::same(0, $status, implode("\n", $output));
        try {
            Assert::throws(
                ExtractorInputException::class,
                'Extractor input may not traverse symlinks: app/junction/secret.txt',
                fn () => $this->request(null, $copy, ['app/junction/secret.txt'])->readBytes('junction/secret.txt'),
            );
        } finally {
            rmdir($junction);
        }
    }

    public function testAPathLeavingTheRepositoryOrItsScopeIsRefused(): void
    {
        Assert::throws(ExtractorInputException::class, 'Path must stay within the repository: ../../etc/passwd', fn () => $this->request()->readBytes('../../etc/passwd'));
        Assert::throws(ExtractorInputException::class, 'Path must stay within the repository: /etc/passwd', fn () => $this->request()->readBytes('/etc/passwd'));
        Assert::throws(
            ExtractorInputException::class,
            "The extractor read app/composer.json, outside its declared scope (app/src); declare it in the definition's scope",
            fn () => $this->request(['app/src'])->readBytes('composer.json'),
        );
        if (self::reads()) {
            Assert::same("<?php\n", $this->request(['app/src'])->readText('src/App.php'));
        }
    }

    public function testAFileOverItsBoundOrNotTheRevisionsIsRefused(): void
    {
        if (self::reads()) {
            Assert::throws(\RuntimeException::class, 'Cannot read extractor input app/composer.json: exceeds 4 bytes', fn () => $this->request()->readBytes('composer.json', 4));
        }
        Assert::throws(ExtractorInputException::class, 'Cannot access extractor input app/missing.php', fn () => $this->request()->readBytes('missing.php'));
    }

    public function testALinkIsNeverFollowed(): void
    {
        if (PHP_OS_FAMILY === 'Windows') {
            return;
        }
        Assert::throws(ExtractorInputException::class, 'Extractor input may not traverse symlinks: app/linked/secret.txt', fn () => $this->request()->readBytes('linked/secret.txt'));
        Assert::throws(ExtractorInputException::class, 'Extractor input may not traverse symlinks: app/secret.txt', fn () => $this->request()->readBytes('secret.txt'));
        Assert::same(true, in_array('secret.txt', $this->request()->files(), true), 'a link is listed, as Git lists it');
    }

    public function testAJunctionIsNeverFollowedOnWindows(): void
    {
        if (PHP_OS_FAMILY !== 'Windows') {
            return;
        }
        $junction = str_replace('/', '\\', "{$this->root}/app/junction");
        exec('mklink /J ' . escapeshellarg($junction) . ' ' . escapeshellarg(str_replace('/', '\\', "{$this->root}/outside")) . ' 2>&1', $output, $status);
        Assert::same(0, $status, implode("\n", $output));
        try {
            Assert::same(true, str_ends_with($this->request()->resolvePath('src'), 'src'));
            Assert::throws(ExtractorInputException::class, 'Extractor input may not traverse symlinks: app/junction', fn () => $this->request()->resolvePath('junction'));
            Assert::throws(ExtractorInputException::class, 'Extractor input may not traverse symlinks: app/junction/secret.txt', fn () => $this->request()->resolvePath('junction/secret.txt'));
        } finally {
            rmdir($junction);
        }
    }

    public function testAFileAParentSwappedForALinkLedToIsntTheFileAtItsPath(): void
    {
        if (!self::reads()) {
            return;
        }
        // As a read sees it when a directory becomes a link after its check: the path leads to the file outside.
        $root = realpath($this->root);
        $handle = fopen("{$root}/app/linked/secret.txt", 'rb');
        try {
            $checked = lstat("{$root}/app/linked/secret.txt");
            Assert::same(false, RepositoryPaths::opens($handle, "{$root}/app/linked/secret.txt", $checked));
            Assert::same(true, RepositoryPaths::opens($handle, "{$root}/outside/secret.txt", $checked));
        } finally {
            fclose($handle);
        }
    }

    public function testAFifoSwappedInAfterItsCheckDoesntHoldTheReadUp(): void
    {
        if (!function_exists('posix_mkfifo')) {
            return;
        }
        $fifo = "{$this->root}/fifo";
        posix_mkfifo($fifo, 0o600);
        // No writer ever opens it: a blocking open would wait here for good.
        $handle = RepositoryPaths::open($fifo);
        Assert::same(true, $handle !== false);
        Assert::same(0o010000, fstat($handle)['mode'] & 0o170000);
        fclose($handle);
    }

    public function testAFileUnlinkedAfterItsOpenIsntTheFileNamedAsLinuxNamesIt(): void
    {
        if (!self::reads()) {
            return;
        }
        // `input (deleted)` was checked; a link swapped in for it led to `input`, which was then unlinked, so Linux names
        // the file opened `input (deleted)`.
        $root = realpath($this->root);
        file_put_contents("{$root}/app/input (deleted)", 'listed');
        file_put_contents("{$root}/app/input", 'unlisted');
        $checked = lstat("{$root}/app/input (deleted)");
        $handle = fopen("{$root}/app/input", 'rb');
        unlink("{$root}/app/input");
        try {
            Assert::same("{$root}/app/input (deleted)", readlink('/proc/self/fd/' . self::descriptor($handle)));
            Assert::same(false, RepositoryPaths::opens($handle, "{$root}/app/input (deleted)", $checked));
            Assert::same(false, RepositoryPaths::opens($handle, "{$root}/app/input (deleted)", fstat($handle)));
            $listed = fopen("{$root}/app/input (deleted)", 'rb');
            Assert::same(true, RepositoryPaths::opens($listed, "{$root}/app/input (deleted)", $checked));
            fclose($listed);
        } finally {
            fclose($handle);
        }
    }

    public function testAnotherDescriptorNamingThePathDoesntVouchForTheOneRead(): void
    {
        if (!self::reads()) {
            return;
        }
        // `input`, open elsewhere in the process and since unlinked, is named `input (deleted)`; the read, through a parent
        // swapped for a link, opened the same file by a hard link outside, which keeps it linked.
        $root = realpath($this->root);
        file_put_contents("{$root}/app/input", 'unlisted');
        link("{$root}/app/input", "{$root}/outside/input");
        $unrelated = fopen("{$root}/app/input", 'rb');
        unlink("{$root}/app/input");
        $handle = fopen("{$root}/outside/input", 'rb');
        try {
            Assert::same(false, RepositoryPaths::opens($handle, "{$root}/app/input (deleted)", fstat($handle)));
        } finally {
            fclose($handle);
            fclose($unrelated);
        }
    }

    /** The descriptor number of `handle`, as `/proc/self/fd` lists it. */
    private static function descriptor($handle): int
    {
        $opened = fstat($handle);
        foreach (scandir('/proc/self/fd') as $descriptor) {
            $held = preg_match('/^\d+$/', $descriptor) === 1 ? @stat("/proc/self/fd/{$descriptor}") : false;
            if ($held !== false && $held['ino'] === $opened['ino'] && $held['dev'] === $opened['dev']) {
                return (int) $descriptor;
            }
        }

        return -1;
    }
}
