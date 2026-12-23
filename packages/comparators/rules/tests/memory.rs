//! How much memory a comparison takes beside the extractions it compares. A
//! comparator runs in a sandbox whose memory follows its input
//! (`Limits::for_input`, from a 256 MiB floor), so a comparison that holds its
//! extractions several more times than it needs fails a large crate's every
//! change with `memory-limit`.
//!
//! This file is its own test binary, with one test, so the allocator it counts
//! with sees only that comparison.

mod common;

use serde_json::{Value, json};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

/// The system allocator, counting the bytes allocated now and the most at once.
struct Counting;

static ALLOCATED: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

fn grew(bytes: usize) {
    let now = ALLOCATED.fetch_add(bytes, Ordering::Relaxed) + bytes;
    PEAK.fetch_max(now, Ordering::Relaxed);
}

// SAFETY: every call is passed to the system allocator as it is; this only counts sizes.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        grew(layout.size());
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        ALLOCATED.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(pointer, layout) }
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if size > layout.size() {
            grew(size - layout.size());
        } else {
            ALLOCATED.fetch_sub(layout.size() - size, Ordering::Relaxed);
        }
        unsafe { System.realloc(pointer, layout, size) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

/// Modules in the generated crate: about 2,000 items a side, a third of a large crate's (`tauri` has 6,265).
const MODULES: usize = 125;

/// Bytes a comparison may hold at once, beyond what it held before it started, per byte of its two extractions' JSON.
/// `api-compatibility` holds about 36 for this crate. Before its CEL values borrowed the extractions' text it held
/// about 48, and in the sandbox (which holds less, with 32-bit pointers) a crate the size of `tauri` went over the
/// 256 MiB its input gets.
const MAX_BYTES_PER_INPUT_BYTE: usize = 40;

/// One side of a Rust crate's public API, as rust-public-api extracts it: `modules` modules, each with a generic
/// struct and its fields, an inherent impl and its methods, a trait and its method, an enum and its variants, and a
/// function. The after side changes one method's return type and adds a function in every tenth module.
fn rust_crate(modules: usize, after: bool) -> Value {
    let mut entities = Vec::new();
    let mut relationships = Vec::new();
    let mut declare = |parent: Option<&str>, id: String, kind: &str, contract: Value, signature: String| {
        if let Some(parent) = parent {
            relationships.push(json!({"id": format!("contains:{parent}>{id}"), "kind": "contains", "from": parent, "to": id}));
        }
        let label = id.rsplit("::").next().unwrap().to_owned();
        entities.push(json!({"id": id, "kind": kind, "label": label, "confidence": "authoritative",
            "data": {"contract": contract, "signature": signature},
            "evidence": [{"kind": "source", "source": "src/lib.rs", "location": {"line": 1}}]}));
    };
    let parameter =
        |name: &str, text: &str| json!({"name": name, "optional": false, "passing": "value", "type": {"text": text}, "variadic": false});
    declare(
        None,
        "rust:big".to_owned(),
        "crate",
        json!({"declaration": "package", "term": "crate", "visibility": "public"}),
        "crate big".to_owned(),
    );
    for module in 0..modules {
        let changed = after && module % 10 == 0;
        let path = format!("rust:big::m{module}");
        declare(
            Some("rust:big"),
            path.clone(),
            "module",
            json!({"declaration": "module", "term": "module", "visibility": "public"}),
            format!("pub mod m{module}"),
        );
        let shape = format!("{path}::Shape");
        declare(
            Some(&path),
            shape.clone(),
            "struct",
            json!({"declaration": "struct", "term": "struct", "visibility": "public", "native": {"shape": "plain"},
                "typeParameters": [{"constraints": [], "name": "S"}]}),
            "pub struct Shape<S> { .. }".to_owned(),
        );
        for field in ["width", "height", "label"] {
            declare(
                Some(&shape),
                format!("{shape}::{field}"),
                "field",
                json!({"declaration": "field", "term": "field", "visibility": "public", "type": {"text": "u32"}}),
                format!("pub {field}: u32"),
            );
        }
        let implementation = format!("{shape}::impl");
        declare(
            Some(&shape),
            implementation.clone(),
            "impl",
            json!({"declaration": "implementation", "term": "impl", "visibility": "public"}),
            "impl<S> Shape<S>".to_owned(),
        );
        for method in ["area", "scale", "describe", "contains"] {
            let returns = if changed && method == "area" { "u64" } else { "u32" };
            declare(
                Some(&implementation),
                format!("{implementation}::{method}"),
                "method",
                json!({"declaration": "method", "term": "method", "visibility": "public", "signatures": [{
                    "parameters": [parameter("self", "&Self"), parameter("factor", "u32")], "returns": {"text": returns}}]}),
                format!("pub fn {method}(&self, factor: u32) -> {returns}"),
            );
        }
        let measure = format!("{path}::Measure");
        declare(
            Some(&path),
            measure.clone(),
            "trait",
            json!({"declaration": "interface", "term": "trait", "visibility": "public", "native": {"dynCompatible": true},
                "typeParameters": [{"constraints": [], "name": "T"}]}),
            "pub trait Measure<T>".to_owned(),
        );
        declare(
            Some(&measure),
            format!("{measure}::measure"),
            "method",
            json!({"abstract": true, "declaration": "method", "term": "trait-method", "visibility": "public", "signatures": [{
                "parameters": [parameter("self", "&Self"), parameter("target", "&T")], "returns": {"text": "bool"}}]}),
            "fn measure(&self, target: &T) -> bool;".to_owned(),
        );
        let mode = format!("{path}::Mode");
        declare(
            Some(&path),
            mode.clone(),
            "enum",
            json!({"declaration": "enum", "term": "enum", "visibility": "public", "nonExhaustive": true}),
            "#[non_exhaustive] pub enum Mode".to_owned(),
        );
        for variant in ["Fast", "Slow"] {
            declare(
                Some(&mode),
                format!("{mode}::{variant}"),
                "variant",
                json!({"declaration": "variant", "term": "variant", "visibility": "public", "native": {"shape": "plain"}}),
                variant.to_owned(),
            );
        }
        let functions: &[&str] = if changed { &["build", "rebuild"] } else { &["build"] };
        for function in functions {
            declare(
                Some(&path),
                format!("{path}::{function}"),
                "function",
                json!({"declaration": "function", "term": "fn", "visibility": "public", "signatures": [{
                    "parameters": [parameter("mode", "Mode")], "returns": {"text": "Shape<u32>"}}]}),
                format!("pub fn {function}(mode: Mode) -> Shape<u32>"),
            );
        }
    }
    json!({"protocolVersion": 0, "schema": "api/v0", "entities": entities, "relationships": relationships,
        "metadata": {"ecosystem": "rust"}})
}

#[test]
fn a_large_crate_s_comparison_holds_its_extractions_text_once() {
    common::with_stack(a_large_crate_s_comparison_holds_its_extractions_text_once_);
}

fn a_large_crate_s_comparison_holds_its_extractions_text_once_() {
    let comparator = projections_comparator_rules::Comparator::from_yaml(&common::rules_text("api-compatibility")).unwrap();
    let (before, after) = (rust_crate(MODULES, false), rust_crate(MODULES, true));
    let bytes = serde_json::to_vec(&before).unwrap().len() + serde_json::to_vec(&after).unwrap().len();
    let held = ALLOCATED.load(Ordering::Relaxed);
    PEAK.store(held, Ordering::Relaxed);
    let comparison = comparator.compare(&before, &after, &json!({})).unwrap();
    let peak = PEAK.load(Ordering::Relaxed) - held;
    // Every tenth module changed a method's return type and added a function, with the relationship holding it.
    assert_eq!(comparison["changes"].as_array().unwrap().len(), MODULES.div_ceil(10) * 3);
    eprintln!(
        "{} items a side, {bytes} bytes of JSON: the comparison held {peak} bytes at most, {:.1} per input byte",
        before["entities"].as_array().unwrap().len(),
        peak as f64 / bytes as f64
    );
    assert!(
        peak <= MAX_BYTES_PER_INPUT_BYTE * bytes,
        "the comparison held {peak} bytes at most, over {MAX_BYTES_PER_INPUT_BYTE} per byte of its {bytes} bytes of input"
    );
}
