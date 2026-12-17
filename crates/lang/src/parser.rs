//! Recursive-descent parser. Precedence (low → high): ternary, or, and, not, comparison,
//! + -, * / %, unary -, postfix (call, history, member).

use crate::ast::{Arg, BinOp, Expr, ExprKind, Header, Kind, Program, Stmt};
use crate::lexer::{Tok, Token};
use crate::span::{Diagnostic, Span};

pub fn parse(tokens: &[Token]) -> Result<Program, Diagnostic> {
    let mut p = Parser {
        t: tokens,
        i: 0,
        depth: 0,
    };
    p.skip_newlines();
    let header = if matches!(p.peek(), Tok::Indicator | Tok::Strategy) {
        Some(p.header()?)
    } else {
        None
    };
    let mut body = Vec::new();
    loop {
        p.skip_newlines();
        if matches!(p.peek(), Tok::Eof) {
            break;
        }
        body.push(p.stmt()?);
        p.end_of_stmt()?;
    }
    Ok(Program { header, body })
}

struct Parser<'a> {
    t: &'a [Token],
    i: usize,
    /// Syntactic nesting: parentheses/sub-expressions, unary chains, blocks, `else if`.
    depth: usize,
}

/// Limits that keep a script from another user from exhausting the stack (a native stack
/// overflow aborts the alerts service; in WASM it kills the viewer's engine). Nesting costs
/// ~10 parser frames per level, so it gets a tight budget; the checker, compiler and VM
/// recurse over the whole tree, which the second budget bounds. Real scripts stay far below
/// both; `a + b + c …` chains of ~150 terms still compile.
pub const MAX_NESTING: usize = 48;
pub const MAX_TREE_DEPTH: usize = 200;

type R<T> = Result<T, Diagnostic>;

impl Parser<'_> {
    /// One nesting level deeper. Callers undo with [`Self::shallower`].
    fn deeper(&mut self) -> R<()> {
        self.depth += 1;
        if self.depth > MAX_NESTING {
            return Err(self.too_deep());
        }
        Ok(())
    }

    fn shallower(&mut self) {
        self.depth -= 1;
    }

    /// The only way to build an expression: measured from its children, so no syntax
    /// (parenthesised chains of chains, for one) can grow the tree past the limit.
    fn node(&self, kind: ExprKind, span: Span) -> R<Expr> {
        let height = kind.height();
        if self.depth + height > MAX_TREE_DEPTH {
            return Err(self.too_deep());
        }
        Ok(Expr { kind, span, height })
    }

    fn too_deep(&self) -> Diagnostic {
        Diagnostic::error(
            self.span(),
            "expression nested too deeply: split it into several `let`s",
        )
    }

    fn peek(&self) -> &Tok {
        &self.t[self.i].tok
    }
    fn span(&self) -> Span {
        self.t[self.i].span
    }
    fn prev_span(&self) -> Span {
        self.t[self.i.saturating_sub(1)].span
    }
    fn bump(&mut self) -> &Token {
        let t = &self.t[self.i];
        if !matches!(t.tok, Tok::Eof) {
            self.i += 1;
        }
        t
    }
    fn eat(&mut self, tok: &Tok) -> bool {
        if self.peek() == tok {
            self.bump();
            true
        } else {
            false
        }
    }
    fn expect(&mut self, tok: &Tok, what: &str) -> R<Span> {
        if self.peek() == tok {
            Ok(self.bump().span)
        } else {
            Err(Diagnostic::error(
                self.span(),
                format!("expected {what}, found {}", describe(self.peek())),
            ))
        }
    }
    fn skip_newlines(&mut self) {
        while matches!(self.peek(), Tok::Newline) {
            self.bump();
        }
    }
    fn end_of_stmt(&mut self) -> R<()> {
        let after_call = matches!(self.t[self.i.saturating_sub(1)].tok, Tok::RParen);
        match self.peek() {
            Tok::Newline => {
                self.bump();
                Ok(())
            }
            Tok::Eof | Tok::RBrace => Ok(()),
            Tok::Assign if after_call => Err(Diagnostic::error(
                self.span(),
                "scripts can't define functions: compute the value with `let`",
            )),
            Tok::Eq | Tok::Ne | Tok::Lt | Tok::Le | Tok::Gt | Tok::Ge => Err(Diagnostic::error(
                self.span(),
                "comparisons don't chain: write `30 < x and x < 70`",
            )),
            other => Err(Diagnostic::error(
                self.span(),
                format!("expected end of line, found {}", describe(other)),
            )),
        }
    }
    fn ident(&mut self, what: &str) -> R<(String, Span)> {
        match self.peek().clone() {
            Tok::Ident(name) => Ok((name, self.bump().span)),
            other => Err(Diagnostic::error(
                self.span(),
                format!("expected {what}, found {}", describe(&other)),
            )),
        }
    }

    fn header(&mut self) -> R<Header> {
        let start = self.span();
        let kind = if matches!(self.bump().tok, Tok::Indicator) {
            Kind::Indicator
        } else {
            Kind::Strategy
        };
        let name = match self.peek().clone() {
            Tok::Str(s) => {
                self.bump();
                s
            }
            Tok::LParen => {
                return Err(Diagnostic::error(
                    self.span(),
                    "the name comes before the settings: `indicator \"Name\" (overlay: true)`",
                ));
            }
            other => {
                return Err(Diagnostic::error(
                    self.span(),
                    format!("expected a quoted name, found {}", describe(&other)),
                ));
            }
        };
        let args = if self.eat(&Tok::LParen) {
            self.args(&Tok::RParen)?
        } else {
            Vec::new()
        };
        let span = start.to(self.prev_span());
        self.end_of_stmt()?;
        Ok(Header {
            kind,
            name,
            args,
            span,
        })
    }

    fn stmt(&mut self) -> R<Stmt> {
        let start = self.span();
        match self.peek() {
            Tok::Let | Tok::Var => {
                let is_var = matches!(self.bump().tok, Tok::Var);
                let (name, _) = self.ident("a variable name")?;
                self.expect(&Tok::Assign, "`=`")?;
                let value = self.expr()?;
                let span = start.to(value.span);
                Ok(if is_var {
                    Stmt::Var { name, value, span }
                } else {
                    Stmt::Let { name, value, span }
                })
            }
            Tok::If => self.if_stmt(),
            Tok::Ident(_)
                if matches!(self.t.get(self.i + 1).map(|t| &t.tok), Some(Tok::Reassign)) =>
            {
                let (name, _) = self.ident("a variable name")?;
                self.bump(); // :=
                let value = self.expr()?;
                let span = start.to(value.span);
                Ok(Stmt::Reassign { name, value, span })
            }
            Tok::Ident(_)
                if matches!(self.t.get(self.i + 1).map(|t| &t.tok), Some(Tok::Assign)) =>
            {
                Err(Diagnostic::error(
                    self.t[self.i + 1].span,
                    "use `let name = …` to declare, or `name := …` to update a `var`",
                ))
            }
            Tok::Ident(w) if (w == "for" || w == "while") && !self.next_is(&Tok::Dot) => {
                Err(Diagnostic::error(
                    start,
                    "there are no loops: use the `ta.*` functions, or a `var` updated on every bar",
                ))
            }
            Tok::Ident(w)
                if matches!(
                    self.t.get(self.i + 1).map(|t| &t.tok),
                    Some(Tok::Plus | Tok::Minus | Tok::Star | Tok::Slash)
                ) && self.t.get(self.i + 2).is_some_and(|t| {
                    t.tok == Tok::Assign || t.tok == self.t[self.i + 1].tok && t.tok != Tok::Minus
                }) =>
            {
                Err(Diagnostic::error(
                    self.t[self.i + 1].span,
                    format!("update a `var` with `{w} := {w} + …`"),
                ))
            }
            _ => Ok(Stmt::Expr(self.expr()?)),
        }
    }

    fn next_is(&self, tok: &Tok) -> bool {
        self.t.get(self.i + 1).is_some_and(|t| t.tok == *tok)
    }

    fn if_stmt(&mut self) -> R<Stmt> {
        let start = self.span();
        self.bump(); // if
        let cond = self.expr()?;
        let then = self.block()?;
        // `else` may start on a later line than the closing brace.
        let next = self.t[self.i..]
            .iter()
            .take_while(|t| t.tok == Tok::Newline)
            .count();
        if matches!(self.t.get(self.i + next).map(|t| &t.tok), Some(Tok::Else)) {
            self.i += next;
        }
        let otherwise = if self.eat(&Tok::Else) {
            if matches!(self.peek(), Tok::If) {
                // `else if` nests one level per branch.
                self.deeper()?;
                let chained = self.if_stmt()?;
                self.shallower();
                vec![chained]
            } else {
                self.block()?
            }
        } else {
            Vec::new()
        };
        Ok(Stmt::If {
            cond,
            then,
            otherwise,
            span: start.to(self.prev_span()),
        })
    }

    fn block(&mut self) -> R<Vec<Stmt>> {
        self.deeper()?;
        let b = self.block_inner();
        self.shallower();
        b
    }

    fn block_inner(&mut self) -> R<Vec<Stmt>> {
        match self.peek() {
            Tok::LBrace => {}
            Tok::Assign => return Err(Diagnostic::error(self.span(), "use `==` to compare")),
            other => {
                return Err(Diagnostic::error(
                    self.span(),
                    format!(
                        "expected `{{`, found {}: the body goes in braces, `if cond {{ … }}`",
                        describe(other)
                    ),
                ));
            }
        }
        let open = self.bump().span;
        let mut out = Vec::new();
        loop {
            self.skip_newlines();
            if self.eat(&Tok::RBrace) {
                return Ok(out);
            }
            if matches!(self.peek(), Tok::Eof) {
                return Err(Diagnostic::error(
                    open,
                    "missing `}`: this `{` is never closed",
                ));
            }
            out.push(self.stmt()?);
            self.end_of_stmt()?;
        }
    }

    fn args(&mut self, close: &Tok) -> R<Vec<Arg>> {
        let open = self.prev_span();
        let mut out = Vec::new();
        if self.eat(close) {
            return Ok(out);
        }
        loop {
            let name = if matches!(self.peek(), Tok::Ident(_))
                && matches!(self.t.get(self.i + 1).map(|t| &t.tok), Some(Tok::Colon))
            {
                let (n, _) = self.ident("an argument name")?;
                self.bump(); // :
                Some(n)
            } else {
                None
            };
            out.push(Arg {
                name,
                value: self.expr()?,
            });
            if self.eat(close) {
                return Ok(out);
            }
            if self.eat(&Tok::Comma) {
                continue;
            }
            if matches!(self.peek(), Tok::Assign) {
                return Err(Diagnostic::error(
                    self.span(),
                    "named arguments use `:`, e.g. `color: color.red`",
                ));
            }
            // Newlines don't end anything inside brackets, so the next token is on a later line.
            if matches!(self.peek(), Tok::Eof) || self.span().line > self.prev_span().line {
                return Err(Diagnostic::error(open, "this `(` is never closed"));
            }
            self.expect(&Tok::Comma, "`,` or `)`")?;
        }
    }

    fn expr(&mut self) -> R<Expr> {
        self.deeper()?;
        let e = self.expr_inner();
        self.shallower();
        e
    }

    fn expr_inner(&mut self) -> R<Expr> {
        let cond = self.or()?;
        if self.eat(&Tok::Question) {
            let a = self.expr()?;
            self.expect(&Tok::Colon, "`:` in `cond ? a : b`")?;
            let b = self.expr()?;
            let span = cond.span.to(b.span);
            return self.node(
                ExprKind::Ternary(Box::new(cond), Box::new(a), Box::new(b)),
                span,
            );
        }
        Ok(cond)
    }

    fn binary(
        &mut self,
        next: fn(&mut Self) -> R<Expr>,
        ops: &[(Tok, BinOp)],
        single: bool,
    ) -> R<Expr> {
        let mut left = next(self)?;
        while let Some(op) = ops
            .iter()
            .find(|(t, _)| t == self.peek())
            .map(|(_, op)| *op)
        {
            self.bump();
            let right = next(self)?;
            let span = left.span.to(right.span);
            left = self.node(ExprKind::Binary(op, Box::new(left), Box::new(right)), span)?;
            if single {
                break; // comparisons don't chain
            }
        }
        Ok(left)
    }

    fn or(&mut self) -> R<Expr> {
        self.binary(Self::and, &[(Tok::Or, BinOp::Or)], false)
    }
    fn and(&mut self) -> R<Expr> {
        self.binary(Self::not, &[(Tok::And, BinOp::And)], false)
    }
    fn not(&mut self) -> R<Expr> {
        if matches!(self.peek(), Tok::Not) {
            let start = self.bump().span;
            self.deeper()?;
            let e = self.not()?;
            self.shallower();
            let span = start.to(e.span);
            return self.node(ExprKind::Not(Box::new(e)), span);
        }
        self.cmp()
    }
    fn cmp(&mut self) -> R<Expr> {
        self.binary(
            Self::add,
            &[
                (Tok::Eq, BinOp::Eq),
                (Tok::Ne, BinOp::Ne),
                (Tok::Lt, BinOp::Lt),
                (Tok::Le, BinOp::Le),
                (Tok::Gt, BinOp::Gt),
                (Tok::Ge, BinOp::Ge),
            ],
            true,
        )
    }
    fn add(&mut self) -> R<Expr> {
        self.binary(
            Self::mul,
            &[(Tok::Plus, BinOp::Add), (Tok::Minus, BinOp::Sub)],
            false,
        )
    }
    fn mul(&mut self) -> R<Expr> {
        self.binary(
            Self::unary,
            &[
                (Tok::Star, BinOp::Mul),
                (Tok::Slash, BinOp::Div),
                (Tok::Percent, BinOp::Rem),
            ],
            false,
        )
    }
    fn unary(&mut self) -> R<Expr> {
        if matches!(self.peek(), Tok::Minus) {
            let start = self.bump().span;
            self.deeper()?;
            let e = self.unary()?;
            self.shallower();
            let span = start.to(e.span);
            return self.node(ExprKind::Neg(Box::new(e)), span);
        }
        self.postfix()
    }

    fn postfix(&mut self) -> R<Expr> {
        let start = self.span();
        let mut e = self.primary()?;
        loop {
            match self.peek() {
                Tok::Dot => {
                    let ExprKind::Name(base) = &e.kind else {
                        return Err(Diagnostic::error(
                            self.span(),
                            "`.` only follows a name (e.g. `ta.sma`)",
                        ));
                    };
                    let base = base.clone();
                    self.bump();
                    let (member, sp) = self.ident("a member name")?;
                    e = self.node(ExprKind::Name(format!("{base}.{member}")), start.to(sp))?;
                }
                Tok::LParen => {
                    let ExprKind::Name(name) = &e.kind else {
                        return Err(Diagnostic::error(
                            self.span(),
                            "only functions can be called",
                        ));
                    };
                    let name = name.clone();
                    self.bump();
                    let args = self.args(&Tok::RParen)?;
                    e = self.node(ExprKind::Call(name, args), start.to(self.prev_span()))?;
                }
                Tok::LBracket => {
                    let ExprKind::Name(name) = &e.kind else {
                        return Err(Diagnostic::error(
                            self.span(),
                            "history `[n]` works on names only: assign the expression with `let` first",
                        ));
                    };
                    let name = name.clone();
                    self.bump();
                    let offset = self.expr()?;
                    self.expect(&Tok::RBracket, "`]`")?;
                    e = self.node(
                        ExprKind::History(name, Box::new(offset)),
                        start.to(self.prev_span()),
                    )?;
                }
                _ => return Ok(e),
            }
        }
    }

    fn primary(&mut self) -> R<Expr> {
        let tok = self.bump().clone();
        let kind = match tok.tok {
            Tok::Num(n) => ExprKind::Num(n),
            Tok::Str(s) => ExprKind::Str(s),
            Tok::Color(c) => ExprKind::Color(c),
            Tok::True => ExprKind::Bool(true),
            Tok::False => ExprKind::Bool(false),
            Tok::Na => ExprKind::Na,
            Tok::Ident(n) => ExprKind::Name(n),
            // `strategy` as a namespace inside expressions: strategy.long, strategy.entry(...)
            Tok::Strategy => ExprKind::Name("strategy".into()),
            Tok::LParen => {
                let e = self.expr()?;
                self.expect(&Tok::RParen, "`)`")?;
                return Ok(e);
            }
            other => {
                return Err(Diagnostic::error(
                    tok.span,
                    format!("expected an expression, found {}", describe(&other)),
                ));
            }
        };
        self.node(kind, tok.span)
    }
}

fn describe(t: &Tok) -> String {
    match t {
        Tok::Num(n) => format!("number `{n}`"),
        Tok::Str(_) => "a string".into(),
        Tok::Color(_) => "a color".into(),
        Tok::Ident(n) => format!("`{n}`"),
        Tok::Newline => "end of line".into(),
        Tok::Eof => "end of script".into(),
        other => format!("`{}`", symbol(other)),
    }
}

fn symbol(t: &Tok) -> &'static str {
    match t {
        Tok::Indicator => "indicator",
        Tok::Strategy => "strategy",
        Tok::Let => "let",
        Tok::Var => "var",
        Tok::If => "if",
        Tok::Else => "else",
        Tok::And => "and",
        Tok::Or => "or",
        Tok::Not => "not",
        Tok::True => "true",
        Tok::False => "false",
        Tok::Na => "na",
        Tok::LParen => "(",
        Tok::RParen => ")",
        Tok::LBrace => "{",
        Tok::RBrace => "}",
        Tok::LBracket => "[",
        Tok::RBracket => "]",
        Tok::Comma => ",",
        Tok::Dot => ".",
        Tok::Colon => ":",
        Tok::Question => "?",
        Tok::Assign => "=",
        Tok::Reassign => ":=",
        Tok::Plus => "+",
        Tok::Minus => "-",
        Tok::Star => "*",
        Tok::Slash => "/",
        Tok::Percent => "%",
        Tok::Eq => "==",
        Tok::Ne => "!=",
        Tok::Lt => "<",
        Tok::Le => "<=",
        Tok::Gt => ">",
        Tok::Ge => ">=",
        _ => "?",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lexer::lex;

    fn p(s: &str) -> R<Program> {
        parse(&lex(s).unwrap())
    }

    #[test]
    fn parses_header_and_statements() {
        let prog = p("indicator \"X\" (overlay: true)\nlet a = 1 + 2 * 3\nvar b = 0\nb := b + 1\nplot(a, \"A\")").unwrap();
        assert_eq!(prog.header.as_ref().unwrap().name, "X");
        assert_eq!(prog.body.len(), 4);
        // precedence: 1 + (2 * 3)
        let Stmt::Let { value, .. } = &prog.body[0] else {
            panic!()
        };
        assert!(
            matches!(&value.kind, ExprKind::Binary(BinOp::Add, _, r) if matches!(r.kind, ExprKind::Binary(BinOp::Mul, _, _)))
        );
    }

    #[test]
    fn parses_if_else_chains_ternaries_and_history() {
        let prog = p("if close > open { plot(1) } else if close < open { plot(2) } else { plot(3) }\nlet c = close[1] > 0 ? #00ff00 : #ff0000").unwrap();
        assert!(
            matches!(&prog.body[0], Stmt::If { otherwise, .. } if matches!(otherwise[0], Stmt::If { .. }))
        );
    }

    #[test]
    fn parentheses_cannot_hide_a_deep_tree() {
        // Each step wraps the last chain as the left operand of a new one.
        let mut e = String::from("1");
        for _ in 0..20 {
            e = format!("({e}){}", "+1".repeat(150));
        }
        let err = p(&format!("let a = {e}")).unwrap_err();
        assert!(err.message.contains("nested too deeply"), "{}", err.message);
        let flat = format!("let a = 1{}", "+1".repeat(150));
        assert!(p(&flat).is_ok());
    }

    #[test]
    fn helpful_errors() {
        let e = p("x = 1").unwrap_err();
        assert!(e.message.contains("let name"));
        let e = p("let a = (1 + 2)[1]").unwrap_err();
        assert!(e.message.contains("history"));
        let e = p("let a = 1 +").unwrap_err();
        assert!(e.message.contains("expected an expression"));
        let e = p("if true { plot(1)").unwrap_err();
        assert!(e.message.contains("missing `}`"));
        assert_eq!(p("let a = 1\nlet b = )").unwrap_err().span.line, 2);
    }
}
