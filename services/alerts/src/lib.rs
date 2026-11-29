//! Price alert evaluator: live 1m bars (Redis) → conditions → event row + user
//! notification (Redis `alerts:user:{id}`, relayed over SSE by the API) + signed webhook.
#![allow(clippy::missing_errors_doc)] // internal service crate

pub mod db;
pub mod engine;
pub mod ssrf;
pub mod webhook;
