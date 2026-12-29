<?php
namespace Fns {
    function a() {}
    const B = 1;
}
namespace {
    function g(): void {}
    class G { public function __construct(public $a) {} }
}
