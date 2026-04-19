use std::sync::Arc;

use axum::Router;
use axum::routing::{get, post};
use sqlx::postgres::PgPoolOptions;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;

mod db;
mod error;
mod filter;
mod handler;
mod models;
mod parser;
mod pipeline;
mod routes;
mod state;

use state::AppState;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt::init();

    let database_url =
        std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgres://importly:importly@localhost:5432/importly".to_string()
        });
    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let port = std::env::var("PORT").unwrap_or_else(|_| "3000".to_string());
    let static_dir = std::env::var("STATIC_DIR").ok();

    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&database_url)
        .await?;

    // Run migrations
    sqlx::migrate!("./migrations").run(&pool).await?;

    let state = Arc::new(AppState::new(pool));

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let api = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/parse", post(routes::parse_data))
        .route("/entities", get(routes::list_entities))
        .route("/generate-filter", post(routes::generate_filter))
        .route("/imports", post(routes::create_import))
        .route("/imports/preview", post(routes::preview_import))
        .route("/imports/{id}", get(routes::get_import))
        .route("/imports/{id}/upload", post(routes::upload_data))
        .route("/imports/{id}/start", post(routes::start_import))
        .route("/imports/{id}/errors", get(routes::get_import_errors))
        .route("/imports/{id}/stream", get(routes::stream_import));

    let mut app = Router::new().nest("/api", api);

    if let Some(dir) = &static_dir {
        app = app.fallback_service(ServeDir::new(dir));
    }

    let app = app.layer(cors).with_state(state);

    let addr = format!("{host}:{port}");
    tracing::info!("Starting server on {addr}");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await?;

    Ok(())
}
