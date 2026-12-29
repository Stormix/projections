use super::search_path;
use std::collections::BTreeMap;

#[test]
fn the_search_path_is_found_in_any_case_on_windows_alone() {
    let spelled = |name: &str| BTreeMap::from([(name.to_owned(), "/bin".to_owned())]);
    assert_eq!(search_path(&spelled("PATH"), false).as_deref(), Some("/bin"));
    assert_eq!(search_path(&spelled("Path"), true).as_deref(), Some("/bin"));
    assert_eq!(search_path(&spelled("Path"), false), None);
    assert_eq!(search_path(&BTreeMap::new(), true), None);
}
