//! `efcore-schema` proposals need a context: its detection patterns match every
//! C# file, so a candidate keeps only the files declaring a class that derives
//! from `DbContext` (or `IdentityDbContext<…>`, `ApiAuthorizationDbContext<…>`
//! and the like), whatever the file is named.

use std::path::Path;

mod connection;

use super::policies::Policy;
use super::steps::Toolchain;
use connection::Code;
pub(super) use connection::{Connection, Read, SecretsId, Source};

const EXTRACTOR: &str = "efcore-schema";

/// Proposed for each project's contexts ([`super::dotnet::candidates`]).
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| contexts(scan.id, scan.root, matched))
    .propose(super::dotnet::projects)
    .toolchain(Toolchain::DotNet)];

/// The files of `matched` that declare a context class when `extractor` is
/// `efcore-schema`, else `matched` unchanged.
pub(super) fn contexts<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    let class = declaration();
    matched
        .into_iter()
        .filter(|(_, file)| super::files::read(&project, file).is_some_and(|text| declares_context(&class, &text)))
        .collect()
}

/// A class whose base is a context: `class AppDb : DbContext`, `partial class Store(DbContextOptions<Store> options)
/// : IdentityDbContext<User>(options)`, `class Db : Microsoft.EntityFrameworkCore.DbContext`. A generic constraint
/// (`where T : DbContext`) or `DbContextOptions` isn't one. The first group is the class's name.
fn declaration() -> regex::Regex {
    regex::Regex::new(
        r"\bclass\s+(\w+)\s*(?:<[^>{;]*>)?\s*(?:\([^){;]*\))?\s*:\s*(?:global::)?(?:\w+\.)*(?:\w*DbContext|IdentityUserContext)\b",
    )
    .expect("valid pattern")
}

fn declares_context(class: &regex::Regex, text: &str) -> bool {
    text.contains("Context") && class.is_match(&code(text))
}

/// The names of the context classes C# `text` declares.
pub(super) fn context_names(text: &str) -> Vec<String> {
    if !text.contains("Context") {
        return Vec::new();
    }
    declaration()
        .captures_iter(&code(text))
        .map(|captures| captures[1].to_owned())
        .collect()
}

/// A class implementing `IDesignTimeDbContextFactory<T>`, capturing the name of `T` without its namespace.
static FACTORY: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r"\bclass\s+\w+\s*(?:<[^>{;]*>)?\s*(?:\([^){;]*\))?\s*:[^{;]*?\bIDesignTimeDbContextFactory\s*<\s*(?:global::)?(?:\w+\.)*(\w+)\s*>",
    )
    .expect("valid pattern")
});

/// The design-time factories in C# `text`: for each class that implements `IDesignTimeDbContextFactory<T>` and isn't
/// abstract, the name of `T` without its namespace, and what its class needs to create it. `dotnet ef` creates a
/// context through one before anything else, so the project holding it extracts without the application's startup. A
/// field or parameter of the interface's type isn't one.
pub(super) fn factories(text: &str) -> Vec<(String, Connection)> {
    if !text.contains("IDesignTimeDbContextFactory") {
        return Vec::new();
    }
    let source = code(text);
    FACTORY
        .captures_iter(&source)
        .filter(|captures| {
            // The declaration's modifiers: what precedes `class` since the previous statement, block or line.
            let start = captures.get(0).map_or(0, |declaration| declaration.start());
            let modifiers = source[..start].rfind(['\n', ';', '{', '}']).map_or(0, |end| end + 1);
            !source[modifiers..start].split_whitespace().any(|word| word == "abstract")
        })
        .map(|captures| {
            let declaration = captures.get(0).expect("the whole match");
            let class = declaration.start()..body_end(&source, declaration.end());
            let file = Code { text, source: &source };
            (captures[1].to_owned(), connection::connection(file.slice(class), file))
        })
        .collect()
}

/// The index just past the class body that opens at the first `{` from `from` in `source`, where comments and
/// literals are blanked; the end of `source` when it doesn't close.
fn body_end(source: &str, from: usize) -> usize {
    let mut depth = 0usize;
    for (index, character) in source[from..].char_indices() {
        match character {
            '{' => depth += 1,
            '}' if depth == 1 => return from + index + 1,
            '}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    source.len()
}

/// C# `text` with its comments and string and character literals (regular, verbatim, interpolated and raw) blanked,
/// so only declarations are left to match. Each blanked character becomes as many spaces as its bytes, and lines are
/// kept, so an index into it is the same index into `text`.
pub(super) fn code(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let at = |index: usize| chars.get(index).copied();
    let mut code = String::with_capacity(text.len());
    let mut index = 0;
    while let Some(character) = at(index) {
        // The index just past a comment or literal starting here.
        let skipped = match (character, at(index + 1)) {
            ('/', Some('/')) => Some((index..chars.len()).find(|&end| chars[end] == '\n').unwrap_or(chars.len())),
            ('/', Some('*')) => Some(
                (index + 3..chars.len())
                    .find(|&end| chars[end - 1] == '*' && chars[end] == '/')
                    .map_or(chars.len(), |end| end + 1),
            ),
            ('"', _) => Some(string(
                &chars,
                index,
                chars[..index].iter().rev().take(2).any(|&before| before == '@'),
            )),
            ('\'', _) => {
                // The quote, an escape's backslash, the character, then on to the closing quote (`'\u0041'`).
                let mut end = index + 2 + usize::from(at(index + 1) == Some('\\'));
                while at(end).is_some_and(|next| next != '\'' && next != '\n') {
                    end += 1;
                }
                Some(end + 1)
            }
            _ => None,
        };
        match skipped {
            Some(end) => {
                // Blanked byte for byte, keeping its lines, so positions in it are positions in `text`.
                for &blanked in &chars[index..end.min(chars.len())] {
                    if blanked == '\n' {
                        code.push('\n');
                    } else {
                        code.extend(std::iter::repeat_n(' ', blanked.len_utf8()));
                    }
                }
                index = end;
            }
            None => {
                code.push(character);
                index += 1;
            }
        }
    }
    code
}

/// The index just past the string literal whose first quote is at `start`.
fn string(chars: &[char], start: usize, verbatim: bool) -> usize {
    let quotes = chars[start..].iter().take_while(|&&quote| quote == '"').count();
    // `""` is an empty string; three or more quotes open a raw string, closed by as many.
    if quotes == 2 {
        return start + 2;
    }
    if quotes >= 3 {
        let mut index = start + quotes;
        while index < chars.len() {
            let run = chars[index..].iter().take_while(|&&quote| quote == '"').count();
            if run >= quotes {
                return index + run;
            }
            index += run.max(1);
        }
        return chars.len();
    }
    let mut index = start + 1;
    while index < chars.len() {
        match chars[index] {
            '\\' if !verbatim => index += 2,
            '"' if verbatim && chars.get(index + 1) == Some(&'"') => index += 2,
            '"' => return index + 1,
            _ => index += 1,
        }
    }
    chars.len()
}

#[cfg(test)]
mod tests {
    use super::{context_names, contexts, declaration, declares_context, factories};
    use std::fs;

    #[test]
    fn contexts_are_found_by_their_base_class_not_their_file_name() {
        let class = declaration();
        for text in [
            "public class DatabaseContext : DbContext\n{\n}",
            "public sealed partial class Store(DbContextOptions<Store> options)\n    : IdentityDbContext<AppUser, IdentityRole, string>(options) { }",
            "class Db : Microsoft.EntityFrameworkCore.DbContext, IDisposable {}",
            "internal class Tenants<TKey> : global::Microsoft.EntityFrameworkCore.DbContext {}",
            "public class Users : IdentityDbContext {}",
            "/* a context */ public class Db /* ours */ : DbContext { string s = \"}\"; char c = '\\''; }",
        ] {
            assert!(declares_context(&class, text), "{text}");
        }
        for text in [
            "public class Repository<T> where T : DbContext {}",
            "public class Options : DbContextOptionsBuilder {}",
            "services.AddDbContext<DatabaseContext>();",
            "public class AppDbContextFactory : IDesignTimeDbContextFactory<AppDbContext> {}",
            "public partial class Initial : Migration {}",
            "// class DatabaseContext : DbContext {}\npublic class Users {}",
            "/* public class DatabaseContext : DbContext {} */",
            "const string Example = \"class DatabaseContext : DbContext {}\";",
            "var example = @\"class \"\"A\"\" : DbContext\" + $\"\"\"\n  class B : DbContext\n  \"\"\";",
        ] {
            assert!(!declares_context(&class, text), "{text}");
        }

        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("src/Data")).unwrap();
        fs::write(
            root.path().join("src/Data/DatabaseContext.cs"),
            "namespace App.Data;\npublic class DatabaseContext(DbContextOptions<DatabaseContext> options) : DbContext(options) {}\n",
        )
        .unwrap();
        fs::write(
            root.path().join("src/Program.cs"),
            "builder.Services.AddDbContext<DatabaseContext>();\n",
        )
        .unwrap();
        let files = ["src/Data/DatabaseContext.cs".to_owned(), "src/Program.cs".to_owned()];
        let matched = files.iter().map(|file| ("**/*.cs", file)).collect::<Vec<_>>();
        assert_eq!(
            contexts("efcore-schema", root.path(), matched.clone()),
            vec![("**/*.cs", &files[0])]
        );
        assert_eq!(contexts("dotnet-di", root.path(), matched.clone()), matched);
    }

    #[test]
    fn context_names_and_the_contexts_design_time_factories_create_are_read_from_code() {
        assert_eq!(
            context_names(
                "public class ShopDb : DbContext {}\n// class Old : DbContext {}\ninternal class Audit : IdentityDbContext<User> {}"
            ),
            ["ShopDb", "Audit"]
        );
        assert!(context_names("public class Users {}").is_empty());
        assert_eq!(
            factory_contexts(
                "public class ShopFactory : IDesignTimeDbContextFactory<App.Data.ShopDb>\n{\n    public ShopDb CreateDbContext(string[] args) => new();\n}\n// IDesignTimeDbContextFactory<Commented>"
            ),
            ["ShopDb"]
        );
        assert!(factory_contexts("services.AddDbContext<ShopDb>();").is_empty());
        // Only a class that implements the interface and can be created is a factory.
        assert!(factory_contexts("private readonly IDesignTimeDbContextFactory<ShopDb> factory;").is_empty());
        assert!(factory_contexts("public abstract class Base : IDesignTimeDbContextFactory<ShopDb> {}").is_empty());
        assert_eq!(
            factory_contexts("internal sealed class F : Base,\n    IDesignTimeDbContextFactory<global::A.ShopDb> {}"),
            ["ShopDb"]
        );
    }

    /// The contexts the design-time factories in C# `text` create.
    fn factory_contexts(text: &str) -> Vec<String> {
        factories(text).into_iter().map(|(name, _)| name).collect()
    }
}
