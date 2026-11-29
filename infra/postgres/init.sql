-- Runs once on first container start. Market tables are created by versioned
-- migrations in infra/postgres/migrations (applied by services/ingest on startup).
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE SCHEMA IF NOT EXISTS market;
