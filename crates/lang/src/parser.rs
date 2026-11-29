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
        tree: 0,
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
    /// Depth of the tree being built: nesting plus left-nested operator chains.
    tree: usize,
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
    /// One nesting level deeper (and one tree level). Callers undo with [`Self::shallower`].
    fn deeper(&mut self) -> R<()> {
        self.depth += 1;
        self.taller(1)?;
        if self.depth > MAX_NESTING {
            return Err(self.too_deep());
        }
        Ok(())
    }

    fn shallower(&mut self) {
        self.depth -= 1;
        self.tree -= 1;
    }

    /// `n` more tree levels without more nesting (an operator chain).
    fn taller(&mut self, n: usize) -> R<()> {
        self.tree += n;
        if self.tree > MAX_TREE_DEPTH {
            return Err(self.too_deep());
        }
        Ok(())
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
        match self.peek() {
            Tok::Newline => {
                self.bump();
                Ok(())
            }
            Tok::Eof | Tok::RBrace => Ok(()),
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
            _ => Ok(Stmt::Expr(self.expr()?)),
        }
    }

    fn if_stmt(&mut self) -> R<Stmt> {
        let start = self.span();
        self.bump(); // if
        let cond = self.expr()?;
        let then = self.block()?;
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
        self.expect(&Tok::LBrace, "`{`")?;
        let mut out = Vec::new();
        loop {
            self.skip_newlines();
            if self.eat(&Tok::RBrace) {
                return Ok(out);
            }
            if matches!(self.peek(), Tok::Eof) {
                return Err(Diagnostic::error(self.span(), "missing `}`"));
            }
            out.push(self.stmt()?);
            self.end_of_stmt()?;
        }
    }

    fn args(&mut self, close: &Tok) -> R<Vec<Arg>> {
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
            return Ok(Expr {
                kind: ExprKind::Ternary(Box::new(cond), Box::new(a), Box::new(b)),
                span,
            });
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
        // Each operator in a chain nests the tree one level deeper (left-associative).
        let mut levels = 0;
        while let Some(op) = ops
            .iter()
            .find(|(t, _)| t == self.peek())
            .map(|(_, op)| *op)
        {
            self.bump();
            self.taller(1)?;
            levels += 1;
            let right = next(self)?;
            let span = left.span.to(right.span);
            left = Expr {
                kind: ExprKind::Binary(op, Box::new(left), Box::new(right)),
                span,
            };
            if single {
                break; // comparisons don't chain
            }
        }
        self.tree -= levels;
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
            return Ok(Expr {
                kind: ExprKind::Not(Box::new(e)),
                span,
            });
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
            return Ok(Expr {
                kind: ExprKind::Neg(Box::new(e)),
                span,
            });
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
                    e = Expr {
                        kind: ExprKind::Name(format!("{base}.{member}")),
                        span: start.to(sp),
                    };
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
                    e = Expr {
                        kind: ExprKind::Call(name, args),
                        span: start.to(self.prev_span()),
                    };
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
                    e = Expr {
                        kind: ExprKind::History(name, Box::new(offset)),
                        span: start.to(self.prev_span()),
                    };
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
        Ok(Expr {
            kind,
            span: tok.span,
        })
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
