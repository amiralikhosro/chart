use crate::span::Span;

#[derive(Debug, Clone, PartialEq)]
pub struct Program {
    pub header: Option<Header>,
    pub body: Vec<Stmt>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Indicator,
    Strategy,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Header {
    pub kind: Kind,
    pub name: String,
    pub args: Vec<Arg>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Stmt {
    Let {
        name: String,
        value: Expr,
        span: Span,
    },
    Var {
        name: String,
        value: Expr,
        span: Span,
    },
    Reassign {
        name: String,
        value: Expr,
        span: Span,
    },
    If {
        cond: Expr,
        then: Vec<Stmt>,
        otherwise: Vec<Stmt>,
        span: Span,
    },
    Expr(Expr),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Rem,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Arg {
    pub name: Option<String>,
    pub value: Expr,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ExprKind {
    Num(f64),
    Str(String),
    Color(u32),
    Bool(bool),
    Na,
    /// A name, possibly dotted (`close`, `ta.sma`, `strategy.long`).
    Name(String),
    Neg(Box<Expr>),
    Not(Box<Expr>),
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Ternary(Box<Expr>, Box<Expr>, Box<Expr>),
    Call(String, Vec<Arg>),
    /// `name[offset]`
    History(String, Box<Expr>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Expr {
    pub kind: ExprKind,
    pub span: Span,
    /// Levels of the tree below and including this node (see `parser::MAX_TREE_DEPTH`).
    pub height: usize,
}

impl ExprKind {
    /// Height of a node of this kind, from its children's.
    #[must_use]
    pub fn height(&self) -> usize {
        1 + match self {
            Self::Neg(a) | Self::Not(a) | Self::History(_, a) => a.height,
            Self::Binary(_, a, b) => a.height.max(b.height),
            Self::Ternary(a, b, c) => a.height.max(b.height).max(c.height),
            Self::Call(_, args) => args.iter().map(|a| a.value.height).max().unwrap_or(0),
            Self::Num(_)
            | Self::Str(_)
            | Self::Color(_)
            | Self::Bool(_)
            | Self::Na
            | Self::Name(_) => 0,
        }
    }
}
