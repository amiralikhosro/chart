//! Alert evaluator. Price alerts: live 1m bars (Redis) → conditions; script alerts: closed
//! bars → `ChartScript` `alert(…)` conditions. Either → event row + user
//! notification (Redis `alerts:user:{id}`, relayed over SSE by the API) + Web Push to the
//! user's browsers + signed webhook.
#![allow(clippy::missing_errors_doc)] // internal service crate

pub mod db;
pub mod engine;
pub mod push;
pub mod script;
pub mod ssrf;
pub mod webhook;
