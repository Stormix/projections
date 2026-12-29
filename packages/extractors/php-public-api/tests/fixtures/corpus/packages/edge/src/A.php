<?php
namespace Édge\Ünï;
/** @api
 * @deprecated   Use B instead.  
 * @since 1.0
 */
#[\Deprecated('Nope', since: '2.0'), Other(1, [2, 3])]
#[Attr( message : "m" )]
abstract class A extends \Base implements I1, \N\I2 {
    use T1, T2 { T1::x insteadof T2; }
    public const string A = 'a', B = 'b';
    final protected const int C = 0xEE + 1e-3 + 0b11 + 0o17 + 1_000.5E+3 - .5;
    case Nope = 1;
    public private(set) ?int $x = null { get => $this->x; set(int $v) { $this->x = $v; } }
    protected(set) public string $y;
    var $legacy;
    public static int|string $z = PHP_INT_MAX-1<<2, $w;
    abstract public function &ref(array &$a, ?A ...$rest): static;
    public function __CONSTRUCT(#[SensitiveParameter] public readonly string $id = "x{$y["k"]}", private int $n = 1, protected $p = new \DateTime( 'now' )) {}
    final public static function gen(): \Generator { yield fn ($x) => $x ?: (int) $x; }
    public function m($a = [ 'a'=>1,'b' =>[ -2 , self :: B ] ], $b = <<<EOT
      heredoc } { $x
      EOT, $c = <<<'N'
nowdoc
N) : int|false {}
}
enum Suit: string implements \JsonSerializable { case Hearts = 'H'; case Spades = 'S'; const X = self::Hearts; public function f(): string { return match($this) { self::Hearts => 'h', default => 's' }; } }
interface I1 extends Countable, \Stringable { public function x(): void; const K = 1; }
trait T1 { public function x() {} }
final readonly class R { public function __construct(public int $a, protected int $b) {} protected function p() {} }
function free(int $a, string ...$b): never { exit; }
const LOOSE = [1, 2], OTHER = 'o';
if (!function_exists('helper')) { function helper(): void {} }
switch ($x) { case $a ? 1 : 2: function inswitch() {} break; default: break; }
if ($a): function alt() {} endif;
$x = readonly(1);
$y = function () { class NotHere {} };
?>
<html><?= $x ?></html>
<?php
class AfterHtml { public function ok() { return '?>'; } }
