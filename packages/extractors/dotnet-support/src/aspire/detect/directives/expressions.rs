//! A directive's expression (`(UsePostgreSQL && !UseApiOnly)`): its tokens, and the condition they parse to.

use super::{Condition, Preprocessor};

/// The tokens of a directive's expression: names, `&&`, `||`, `==`, `!=` and single characters, up to a `//` comment.
pub(super) fn directive_tokens(expression: &str) -> Vec<String> {
    let chars: Vec<char> = expression.chars().collect();
    let mut tokens = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        let character = chars[index];
        if character == '/' && chars.get(index + 1) == Some(&'/') {
            break;
        }
        if character.is_whitespace() {
            index += 1;
        } else if character.is_alphanumeric() || character == '_' {
            let start = index;
            while index < chars.len() && (chars[index].is_alphanumeric() || chars[index] == '_') {
                index += 1;
            }
            tokens.push(chars[start..index].iter().collect());
        } else {
            let pair: String = chars[index..(index + 2).min(chars.len())].iter().collect();
            if ["&&", "||", "==", "!="].contains(&pair.as_str()) {
                tokens.push(pair);
                index += 2;
            } else {
                tokens.push(character.to_string());
                index += 1;
            }
        }
    }
    tokens
}

/// Parses a directive's tokens as C# binds them: `||`, then `&&`, then `==` and `!=`, then `!` and parentheses.
pub(super) struct Parser<'a> {
    pub(super) tokens: &'a [String],
    pub(super) at: usize,
    pub(super) preprocessor: &'a Preprocessor,
}

impl Parser<'_> {
    fn eat(&mut self, token: &str) -> bool {
        let found = self.tokens.get(self.at).is_some_and(|next| next == token);
        self.at += usize::from(found);
        found
    }

    pub(super) fn or(&mut self) -> Option<Condition> {
        let mut terms = vec![self.and()?];
        while self.eat("||") {
            terms.push(self.and()?);
        }
        Some(Condition::or(terms))
    }

    fn and(&mut self) -> Option<Condition> {
        let mut terms = vec![self.equality()?];
        while self.eat("&&") {
            terms.push(self.equality()?);
        }
        Some(Condition::and(terms))
    }

    fn equality(&mut self) -> Option<Condition> {
        let mut left = self.unary()?;
        loop {
            let equal = if self.eat("==") {
                true
            } else if self.eat("!=") {
                false
            } else {
                return Some(left);
            };
            left = Condition::equals(left, self.unary()?, equal);
        }
    }

    fn unary(&mut self) -> Option<Condition> {
        if self.eat("!") {
            return Some(self.unary()?.not());
        }
        if self.eat("(") {
            let inner = self.or()?;
            return self.eat(")").then_some(inner);
        }
        let token = self.tokens.get(self.at)?;
        if !token.starts_with(|character: char| character.is_alphanumeric() || character == '_') {
            return None;
        }
        self.at += 1;
        Some(self.preprocessor.symbol(token))
    }
}
