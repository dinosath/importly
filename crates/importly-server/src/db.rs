use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppError;
use crate::models::{ImportErrorRow, ImportJobRow};

pub async fn create_job(
    pool: &PgPool,
    id: Uuid,
    entity: &str,
    filter: Option<&str>,
    source_type: &str,
    dry_run: bool,
    batch_size: i32,
    data: Option<&serde_json::Value>,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO import_jobs (id, entity, status, filter, source_type, dry_run, batch_size, data)
         VALUES ($1, $2, 'pending', $3, $4, $5, $6, $7)",
    )
    .bind(id)
    .bind(entity)
    .bind(filter)
    .bind(source_type)
    .bind(dry_run)
    .bind(batch_size)
    .bind(data)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_job(pool: &PgPool, id: Uuid) -> Result<ImportJobRow, AppError> {
    sqlx::query_as::<_, ImportJobRow>("SELECT * FROM import_jobs WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Job {id} not found")))
}

pub async fn update_job_status(pool: &PgPool, id: Uuid, status: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE import_jobs SET status = $1, updated_at = NOW() WHERE id = $2")
        .bind(status)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn update_job_total(pool: &PgPool, id: Uuid, total: i32) -> Result<(), AppError> {
    sqlx::query("UPDATE import_jobs SET total = $1, updated_at = NOW() WHERE id = $2")
        .bind(total)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn update_job_progress(
    pool: &PgPool,
    id: Uuid,
    processed: i32,
    failed: i32,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE import_jobs SET processed = $1, failed = $2, updated_at = NOW() WHERE id = $3",
    )
    .bind(processed)
    .bind(failed)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn update_job_data(
    pool: &PgPool,
    id: Uuid,
    data: &serde_json::Value,
) -> Result<(), AppError> {
    sqlx::query("UPDATE import_jobs SET data = $1, updated_at = NOW() WHERE id = $2")
        .bind(data)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn update_job_filter(
    pool: &PgPool,
    id: Uuid,
    filter: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query("UPDATE import_jobs SET filter = $1, updated_at = NOW() WHERE id = $2")
        .bind(filter)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_job_errors(pool: &PgPool, job_id: Uuid) -> Result<Vec<ImportErrorRow>, AppError> {
    let errors = sqlx::query_as::<_, ImportErrorRow>(
        "SELECT * FROM import_errors WHERE job_id = $1 ORDER BY row_index",
    )
    .bind(job_id)
    .fetch_all(pool)
    .await?;
    Ok(errors)
}

pub async fn insert_import_error(
    pool: &PgPool,
    job_id: Uuid,
    row_index: i32,
    error_message: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO import_errors (id, job_id, row_index, error_message) VALUES ($1, $2, $3, $4)",
    )
    .bind(Uuid::new_v4())
    .bind(job_id)
    .bind(row_index)
    .bind(error_message)
    .execute(pool)
    .await?;
    Ok(())
}
