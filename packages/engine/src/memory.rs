//! The Engine module's allocator: dlmalloc, as Rust's own Wasm allocator, over
//! a memory that grows in larger steps.
//!
//! dlmalloc grows the memory by about what one allocation needs, often a
//! page. The JavaScript Engine (wasm2js) runs each `memory.grow` by copying
//! the whole heap into a new buffer, so a large comparison copied its heap
//! hundreds of times. Here a grow adds at least as much as the memory already
//! holds, up to [`MAX_STEP_BYTES`]: the memory doubles until then, and a large
//! comparison grows it a few times. `memory.size` is still the memory's real
//! size.
//!
//! Steps alone still copied a large heap several times within one call, and
//! each dead copy stayed in the page's memory while the browser's collector,
//! which counts it, put off collecting: when the collector started marking
//! during a grow, it kept the old copy until long after the load (#1642's
//! larger peak). So a request also reserves memory for the work it brings
//! ([`RESERVED_PER_REQUEST_BYTE`] times its length, up to
//! [`MAX_RESERVED_BYTES`]): the grow it needs takes the memory there at
//! once, and a page's first request, its document, grows a small heap once.
//!
//! If WebAssembly refuses the larger step, the grow asks for exactly what
//! dlmalloc needs. wasm2js doesn't catch a failure to allocate the new buffer,
//! so in the JavaScript Engine a step that can't be allocated throws, as any
//! failed grow did before.
//!
//! Only the Engine module installs it. A comparator host bounds a module's
//! memory and fails the run whose grow passes the bound, even one the module
//! would recover from (the comparator runtime's limiter), so a comparator
//! module grows only by what it needs.

use core::alloc::{GlobalAlloc, Layout};
use core::arch::wasm32;
use core::cell::{Cell, UnsafeCell};
use core::ptr;
use dlmalloc::{Allocator, Dlmalloc};

#[cfg(target_feature = "atomics")]
compile_error!("the Engine's allocator assumes a single-threaded Wasm module");

const PAGE_BYTES: usize = 64 * 1024;
/// The most a grow adds beyond what dlmalloc asked for.
const MAX_STEP_BYTES: usize = 64 * 1024 * 1024;
/// The memory a request reserves per byte of it. Handling a request held about
/// 9 times it to parse JSON, 16 to normalize, 22 to canonicalize and 11 to
/// validate a comparison. A page's first request is its whole document, twice
/// each side the later ones send, and a heap that has handled one needed up to
/// 15 times that document to load it, so 16 times holds the load. Too little
/// leaves a late grow, which can keep a dead copy of a large heap; too much
/// only delays the page's next collection.
const RESERVED_PER_REQUEST_BYTE: usize = 16;
/// The most memory one request reserves: a step wasm2js can't allocate throws.
const MAX_RESERVED_BYTES: usize = 1024 * 1024 * 1024;

/// The bytes to grow by when dlmalloc needs `needed`: the memory's own size,
/// at most [`MAX_STEP_BYTES`], `needed` if that's more, or what takes the
/// memory to `reserved` in one grow. Whole pages.
fn step_bytes(needed: usize, memory_bytes: usize, reserved: usize) -> usize {
    needed
        .max(memory_bytes.min(MAX_STEP_BYTES))
        .max(reserved.saturating_sub(memory_bytes))
        .div_ceil(PAGE_BYTES)
        * PAGE_BYTES
}

struct Reserved(Cell<usize>);
// The module is single-threaded (no `atomics`), so nothing shares the cell.
unsafe impl Sync for Reserved {}
static RESERVED: Reserved = Reserved(Cell::new(0));

/// Sizes the memory's next grow for a request of `length` bytes, so a large
/// request grows the memory once, not in steps that copy an ever larger heap.
pub fn reserve_for_request(length: usize) {
    RESERVED
        .0
        .set(length.saturating_mul(RESERVED_PER_REQUEST_BYTE).min(MAX_RESERVED_BYTES));
}

/// Grows the memory by `bytes`, whole pages, and returns the new region.
fn grow(bytes: usize) -> Option<(*mut u8, usize)> {
    let pages = bytes.div_ceil(PAGE_BYTES);
    let previous = wasm32::memory_grow(0, pages);
    if previous == usize::MAX {
        return None;
    }
    let base = previous * PAGE_BYTES;
    let size = pages * PAGE_BYTES;
    // As dlmalloc's own Wasm system: a region that ends at the top of the
    // address space keeps its last bytes back, so no pointer wraps to 0.
    if base.wrapping_add(size) == 0 {
        Some((base as *mut u8, size - 16))
    } else {
        Some((base as *mut u8, size))
    }
}

struct SteppedMemory;

unsafe impl Allocator for SteppedMemory {
    fn alloc(&self, size: usize) -> (*mut u8, usize, u32) {
        let step = step_bytes(size, wasm32::memory_size(0) * PAGE_BYTES, RESERVED.0.get());
        match grow(step).or_else(|| if step > size { grow(size) } else { None }) {
            Some((base, size)) => (base, size, 0),
            None => (ptr::null_mut(), 0, 0),
        }
    }

    fn remap(&self, _ptr: *mut u8, _old_size: usize, _new_size: usize, _can_move: bool) -> *mut u8 {
        ptr::null_mut()
    }

    fn free_part(&self, _ptr: *mut u8, _old_size: usize, _new_size: usize) -> bool {
        false
    }

    fn free(&self, _ptr: *mut u8, _size: usize) -> bool {
        false
    }

    fn can_release_part(&self, _flags: u32) -> bool {
        false
    }

    fn allocates_zeros(&self) -> bool {
        true
    }

    fn page_size(&self) -> usize {
        PAGE_BYTES
    }
}

/// The global allocator the Engine's Wasm entry installs.
pub struct SteppedAllocator(UnsafeCell<Dlmalloc<SteppedMemory>>);

// The module is single-threaded (no `atomics`), so nothing shares the cell.
unsafe impl Sync for SteppedAllocator {}

impl SteppedAllocator {
    pub const fn new() -> Self {
        Self(UnsafeCell::new(Dlmalloc::new_with_allocator(SteppedMemory)))
    }
}

unsafe impl GlobalAlloc for SteppedAllocator {
    #[inline(never)]
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe { (*self.0.get()).malloc(layout.size(), layout.align()) }
    }

    #[inline(never)]
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        unsafe { (*self.0.get()).calloc(layout.size(), layout.align()) }
    }

    #[inline(never)]
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { (*self.0.get()).free(pointer, layout.size(), layout.align()) }
    }

    #[inline(never)]
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        unsafe { (*self.0.get()).realloc(pointer, layout.size(), layout.align(), new_size) }
    }
}
