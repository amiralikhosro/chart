//! Tokens with spans. Newlines are significant (they end statements) except inside
//! parentheses/brackets and after an operator, so long expressions can wrap.

use crate::span::{Diagnostic, Span};

#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Num(f64),
    Str(String),
    Color(u32),
    Ident(String),
    // keywords
    Indicator,
    Strategy,
    Let,
    Var,
    If,
    Else,
    And,
    Or,
    Not,
    True,
    False,
    Na,
    // punctuation
    LParen,
    RParen,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    Comma,
    Dot,
    Colon,
    Question,
    Assign,   // =
    Reassign, // :=
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Newline,
    Eof,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Token {
    pub tok: Tok,
    pub span: Span,
}

pub fn lex(src: &str) -> Result<Vec<Token>, Diagnostic> {
    let chars: Vec<char> = src.chars().collect();
    let mut out: Vec<Token> = Vec::new();
    let (mut i, mut line, mut col) = (0usize, 1u32, 1u32);
    let mut depth = 0i32; // ( and [ nesting: newlines inside are not statement ends

    let span_at = |line: u32, col: u32, len: usize| Span {
        line,
        col,
        end_line: line,
        end_col: col + u32::try_from(len).unwrap_or(u32::MAX),
    };

    while i < chars.len() {
        let c = chars[i];
        let start_col = col;
        // whitespace, including the no-break spaces and BOM that pasted text carries
        if c != '\n' && (c.is_whitespace() || c == '\u{feff}') {
            i += 1;
            col += 1;
            continue;
        }
        if c == '\n' {
            let continues = out.last().is_some_and(|t| continues_line(&t.tok));
            if depth == 0
                && !continues
                && !matches!(out.last().map(|t| &t.tok), Some(Tok::Newline) | None)
            {
                out.push(Token {
                    tok: Tok::Newline,
                    span: span_at(line, col, 1),
                });
            }
            i += 1;
            line += 1;
            col = 1;
            continue;
        }
        // comments
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
                col += 1;
            }
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            return Err(Diagnostic::error(
                span_at(line, col, 2),
                "comments start with `//` and run to the end of the line",
            ));
        }
        // numbers
        if c.is_ascii_digit() || (c == '.' && chars.get(i + 1).is_some_and(char::is_ascii_digit)) {
            let start = i;
            while i < chars.len()
                && (chars[i].is_ascii_digit() || chars[i] == '.' || chars[i] == '_')
            {
                i += 1;
            }
            if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
                i += 1;
                if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
                    i += 1;
                }
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
            }
            let text: String = chars[start..i].iter().filter(|c| **c != '_').collect();
            let len = i - start;
            let n = text.parse::<f64>().map_err(|_| {
                Diagnostic::error(
                    span_at(line, start_col, len),
                    format!("invalid number `{text}`"),
                )
            })?;
            out.push(Token {
                tok: Tok::Num(n),
                span: span_at(line, start_col, len),
            });
            col += u32::try_from(len).unwrap_or(0);
            continue;
        }
        // identifiers / keywords
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let len = i - start;
            let tok = match word.as_str() {
                "indicator" => Tok::Indicator,
                "strategy" if !matches!(chars.get(i), Some('.')) => Tok::Strategy,
                "let" => Tok::Let,
                "var" => Tok::Var,
                "if" => Tok::If,
                "else" => Tok::Else,
                "and" => Tok::And,
                "or" => Tok::Or,
                "not" => Tok::Not,
                "true" => Tok::True,
                "false" => Tok::False,
                "na" => Tok::Na,
                _ => Tok::Ident(word),
            };
            out.push(Token {
                tok,
                span: span_at(line, start_col, len),
            });
            col += u32::try_from(len).unwrap_or(0);
            continue;
        }
        // strings
        if c == '"' || c == '\'' {
            let quote = c;
            let start = i;
            i += 1;
            let mut s = String::new();
            while i < chars.len() && chars[i] != quote {
                if chars[i] == '\n' {
                    return Err(Diagnostic::error(
                        span_at(line, start_col, i - start),
                        "unterminated string",
                    ));
                }
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 1;
                    s.push(match chars[i] {
                        'n' => '\n',
                        't' => '\t',
                        other => other,
                    });
                } else {
                    s.push(chars[i]);
                }
                i += 1;
            }
            if i >= chars.len() {
                return Err(Diagnostic::error(
                    span_at(line, start_col, i - start),
                    "unterminated string",
                ));
            }
            i += 1;
            let len = i - start;
            out.push(Token {
                tok: Tok::Str(s),
                span: span_at(line, start_col, len),
            });
            col += u32::try_from(len).unwrap_or(0);
            continue;
        }
        // colors #rrggbb / #rrggbbaa
        if c == '#' {
            let start = i;
            i += 1;
            while i < chars.len() && chars[i].is_ascii_hexdigit() {
                i += 1;
            }
            let hex: String = chars[start + 1..i].iter().collect();
            let len = i - start;
            let sp = span_at(line, start_col, len);
            let rgba = match hex.len() {
                6 => u32::from_str_radix(&hex, 16).map(|v| (v << 8) | 0xff),
                8 => u32::from_str_radix(&hex, 16),
                0 => {
                    return Err(Diagnostic::error(
                        sp,
                        "comments start with `//`, colors are #rrggbb",
                    ));
                }
                _ => return Err(Diagnostic::error(sp, "colors are #rrggbb or #rrggbbaa")),
            }
            .map_err(|_| Diagnostic::error(sp, "invalid color"))?;
            out.push(Token {
                tok: Tok::Color(rgba),
                span: sp,
            });
            col += u32::try_from(len).unwrap_or(0);
            continue;
        }
        // punctuation
        let two: String = chars[i..chars.len().min(i + 2)].iter().collect();
        let (tok, len) = match two.as_str() {
            ":=" => (Tok::Reassign, 2),
            "==" => (Tok::Eq, 2),
            "!=" => (Tok::Ne, 2),
            "<=" => (Tok::Le, 2),
            ">=" => (Tok::Ge, 2),
            _ => match c {
                '(' => (Tok::LParen, 1),
                ')' => (Tok::RParen, 1),
                '{' => (Tok::LBrace, 1),
                '}' => (Tok::RBrace, 1),
                '[' => (Tok::LBracket, 1),
                ']' => (Tok::RBracket, 1),
                ',' => (Tok::Comma, 1),
                '.' => (Tok::Dot, 1),
                ':' => (Tok::Colon, 1),
                '?' => (Tok::Question, 1),
                '=' => (Tok::Assign, 1),
                '+' => (Tok::Plus, 1),
                '-' => (Tok::Minus, 1),
                '*' => (Tok::Star, 1),
                '/' => (Tok::Slash, 1),
                '%' => (Tok::Percent, 1),
                '<' => (Tok::Lt, 1),
                '>' => (Tok::Gt, 1),
                ';' => (Tok::Newline, 1),
                other => {
                    return Err(Diagnostic::error(
                        span_at(line, col, 1),
                        match other {
                            '&' => "use `and` instead of `&`".to_owned(),
                            '|' => "use `or` instead of `|`".to_owned(),
                            '!' => "use `not` instead of `!`".to_owned(),
                            '^' => "powers are `math.pow(a, b)`".to_owned(),
                            '“' | '”' | '„' | '‘' | '’' => {
                                format!("use straight quotes \" instead of `{other}`")
                            }
                            _ => format!("unexpected character `{other}`"),
                        },
                    ));
                }
            },
        };
        match tok {
            Tok::LParen | Tok::LBracket => depth += 1,
            Tok::RParen | Tok::RBracket => depth -= 1,
            _ => {}
        }
        out.push(Token {
            tok,
            span: span_at(line, col, len),
        });
        i += len;
        col += u32::try_from(len).unwrap_or(0);
    }
    if !matches!(out.last().map(|t| &t.tok), Some(Tok::Newline) | None) {
        out.push(Token {
            tok: Tok::Newline,
            span: span_at(line, col, 0),
        });
    }
    out.push(Token {
        tok: Tok::Eof,
        span: span_at(line, col, 0),
    });
    Ok(out)
}

/// A line ending after one of these continues on the next line.
fn continues_line(t: &Tok) -> bool {
    matches!(
        t,
        Tok::Plus
            | Tok::Minus
            | Tok::Star
            | Tok::Slash
            | Tok::Percent
            | Tok::Eq
            | Tok::Ne
            | Tok::Lt
            | Tok::Le
            | Tok::Gt
            | Tok::Ge
            | Tok::And
            | Tok::Or
            | Tok::Not
            | Tok::Question
            | Tok::Colon
            | Tok::Comma
            | Tok::Assign
            | Tok::Reassign
            | Tok::Dot
            | Tok::LBrace
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toks(s: &str) -> Vec<Tok> {
        lex(s).unwrap().into_iter().map(|t| t.tok).collect()
    }

    #[test]
    fn lexes_a_line() {
        assert_eq!(
            toks("let x = close[1] >= 2.5 // c"),
            vec![
                Tok::Let,
                Tok::Ident("x".into()),
                Tok::Assign,
                Tok::Ident("close".into()),
                Tok::LBracket,
                Tok::Num(1.0),
                Tok::RBracket,
                Tok::Ge,
                Tok::Num(2.5),
                Tok::Newline,
                Tok::Eof
            ]
        );
    }

    #[test]
    fn colors_strings_and_continuations() {
        assert_eq!(toks("#ff0000")[0], Tok::Color(0xff00_00ff));
        assert_eq!(toks("'a\\'b'")[0], Tok::Str("a'b".into()));
        // Newline after an operator or inside parens doesn't end the statement.
        assert!(
            !toks("a +\nb").contains(&Tok::Newline)
                || toks("a +\nb")
                    .iter()
                    .filter(|t| **t == Tok::Newline)
                    .count()
                    == 1
        );
        assert_eq!(
            toks("f(1,\n2)")
                .iter()
                .filter(|t| **t == Tok::Newline)
                .count(),
            1
        );
        // `strategy.entry` is an identifier path, `strategy "x"` the header keyword.
        assert_eq!(toks("strategy.entry")[0], Tok::Ident("strategy".into()));
        assert_eq!(toks("strategy \"x\"")[0], Tok::Strategy);
    }

    #[test]
    fn reports_positions() {
        let e = lex("let x = 1\nlet y = $").unwrap_err();
        assert_eq!((e.span.line, e.span.col), (2, 9));
    }
}
