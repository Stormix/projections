use super::{MAX_EXTRACTION_BYTES, fingerprint, load};

#[test]
fn an_edit_that_keeps_length_and_mtime_is_still_a_change() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("extract.py");
    std::fs::write(&path, "print(1)").unwrap();
    let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
    let before = fingerprint(std::slice::from_ref(&path));
    std::fs::write(&path, "print(2)").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    assert_ne!(before, fingerprint(std::slice::from_ref(&path)));
}

#[test]
fn an_extraction_file_past_the_extraction_limit_says_what_the_limit_is() {
    let directory = tempfile::tempdir().unwrap();
    // Sparse: its length is past the limit without writing it.
    std::fs::File::create(directory.path().join("huge.json"))
        .unwrap()
        .set_len(MAX_EXTRACTION_BYTES as u64 + 1)
        .unwrap();
    let scenarios = directory.path().join("scenarios.json");
    let document = serde_json::json!({"format": "projections.scenarios", "version": 0, "renderer": "graph",
        "scenarios": [{"id": "huge", "title": "Huge", "extraction": "huge.json"}]});
    std::fs::write(&scenarios, document.to_string()).unwrap();
    let loaded = load(&[scenarios], &[], "", false, false);
    let errors = loaded.errors();
    let expected = format!(
        "scenarios[0].extraction huge.json: is {} bytes, more than the 144 MiB an extraction file may be: an extraction may be at most 128 MiB, and a saved extraction document 16 MiB more",
        MAX_EXTRACTION_BYTES + 1
    );
    assert!(errors.len() == 1 && errors[0].ends_with(&expected), "{errors:?}");
}
