//! An ES module preload's URL as the file it names.

/// The file an ES module's preload names, as a URL: its query and fragment aside (`./setup.mjs?v=1`), its
/// percent-encoded bytes decoded (`./setup%20hook.mjs` is `setup hook.mjs`). `None` for one that can't be decoded, or
/// that encodes a path separator, which Node refuses.
pub(super) fn url_path(value: &str) -> Option<String> {
    let path = value.split(['?', '#']).next().unwrap_or(value).as_bytes();
    let mut decoded = Vec::with_capacity(path.len());
    let mut index = 0;
    while let Some(&byte) = path.get(index) {
        if byte == b'%' {
            let hex = std::str::from_utf8(path.get(index + 1..index + 3)?).ok()?;
            let byte = u8::from_str_radix(hex, 16).ok()?;
            if matches!(byte, b'/' | b'\\') {
                return None;
            }
            decoded.push(byte);
            index += 3;
        } else {
            decoded.push(byte);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}
