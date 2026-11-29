//! Paper-trading broker: keeps every open simulated order in memory, triggers them on the
//! live 1m stream (`engine`), and executes fills transactionally in Postgres (`db`,
//! accounting in `ledger`).

#![allow(clippy::missing_errors_doc)] // internal service crate

pub mod db;
pub mod engine;
pub mod ledger;
