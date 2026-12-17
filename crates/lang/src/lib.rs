//! `ChartScript`: a small, loop-free language for indicators and strategies.
//!
//! ```text
//! indicator "RSI bands" (overlay: false)
//! let len = input.int("Length", 14, min: 1)
//! let r = ta.rsi(close, len)
//! plot(r, "RSI", color: r > 70 ? #e5484d : #2f8cf0)
//! hline(70)
//! hline(30)
//! ```
//!
//! Pipeline: [`lexer`] → [`parser`] → [`compile`] (names, types, IR) → [`vm`] (bar by bar)
//! with [`strategy`] backtesting. TA builtins reuse `engine-core`'s streaming indicators.
#![allow(clippy::missing_errors_doc)]
// A lexer/parser/interpreter has long match-heavy functions and short math names by
// nature; splitting them would hurt readability more than it helps.
#![allow(
    clippy::too_many_lines,
    clippy::many_single_char_names,
    clippy::match_same_arms
)]

pub mod ast;
pub mod builtins;
pub mod compile;
pub mod lexer;
pub mod parser;
pub mod span;
pub mod strategy;
pub mod ta;
pub mod vm;

pub use compile::{Compiled, Meta};
pub use span::{Diagnostic, Severity, Span};
pub use vm::{
    Bars, BoxOut, Drawings, LabelOut, LineOut, MAX_DRAWINGS, Output, PlotOut, run, warmup_bars,
};

/// Lex, parse and check a script.
pub fn check(source: &str) -> Result<Compiled, Vec<Diagnostic>> {
    if source.len() > 64 * 1024 {
        return Err(vec![Diagnostic::error(
            Span::default(),
            "scripts are limited to 64 KB",
        )]);
    }
    let tokens = lexer::lex(source).map_err(|e| vec![e])?;
    let program = parser::parse(&tokens).map_err(|e| vec![e])?;
    compile::compile(&program)
}
