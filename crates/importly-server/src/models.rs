use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::handler::EntityField;
use crate::parser::{DataFormat, FieldInfo};

// --- Database row types ---

#[derive(Debug, sqlx::FromRow)]
pub struct ImportJobRow {
    pub id: Uuid,
    pub entity: String,
    pub status: String,
    pub filter: Option<String>,
    pub source_type: String,
    pub dry_run: bool,
    pub batch_size: i32,
    pub total: i32,
    pub processed: i32,
    pub failed: i32,
    pub data: Option<serde_json::Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
pub struct ImportErrorRow {
    pub id: Uuid,
    pub job_id: Uuid,
    pub row_index: i32,
    pub error_message: String,
    pub created_at: DateTime<Utc>,
}

// --- API request types ---

#[derive(Debug, Deserialize)]
pub struct CreateImportRequest {
    pub entity: String,
    #[serde(default = "default_source_type")]
    pub source_type: String,
    pub data: Option<serde_json::Value>,
    pub filter: Option<String>,
    #[serde(default)]
    pub options: ImportOptions,
}

fn default_source_type() -> String {
    "json".to_string()
}

#[derive(Debug, Deserialize)]
pub struct ImportOptions {
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default = "default_batch_size")]
    pub batch_size: i32,
}

impl Default for ImportOptions {
    fn default() -> Self {
        Self {
            dry_run: false,
            batch_size: 100,
        }
    }
}

fn default_batch_size() -> i32 {
    100
}

#[derive(Debug, Deserialize)]
pub struct StartImportRequest {
    pub filter: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PreviewRequest {
    pub data: serde_json::Value,
    pub filter: Option<String>,
    pub entity: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ParseRequest {
    pub data: String,
    pub format: Option<DataFormat>,
}

#[derive(Debug, Deserialize)]
pub struct GenerateFilterRequest {
    pub mappings: Vec<FieldMapping>,
    #[serde(default)]
    pub is_array: bool,
}

#[derive(Debug, Deserialize)]
pub struct FieldMapping {
    pub source: String,
    pub target: String,
}

// --- API response types ---

#[derive(Debug, Serialize)]
pub struct ImportJobResponse {
    pub id: Uuid,
    pub entity: String,
    pub status: String,
    pub progress: f64,
    pub stats: ImportStats,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct ImportStats {
    pub total: i32,
    pub processed: i32,
    pub failed: i32,
}

#[derive(Debug, Serialize)]
pub struct CreateImportResponse {
    pub job_id: Uuid,
    pub status: String,
}

#[derive(Debug, Serialize)]
pub struct PreviewResponse {
    pub preview: Vec<serde_json::Value>,
    pub validation_errors: Vec<ValidationError>,
}

#[derive(Debug, Serialize)]
pub struct ValidationError {
    pub row: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ImportErrorResponse {
    pub row: i32,
    pub error: String,
}

#[derive(Debug, Serialize)]
pub struct ParseResponse {
    pub format: DataFormat,
    pub data: serde_json::Value,
    pub schema: Vec<FieldInfo>,
    pub row_count: usize,
}

#[derive(Debug, Serialize)]
pub struct EntityInfo {
    pub name: String,
    pub fields: Vec<EntityField>,
}

#[derive(Debug, Serialize)]
pub struct GenerateFilterResponse {
    pub filter: String,
}

/// SSE event for streaming import progress.
#[derive(Debug, Serialize)]
pub struct ImportProgressEvent {
    pub status: String,
    pub total: i32,
    pub processed: i32,
    pub failed: i32,
    pub progress: f64,
}

// --- Conversions ---

impl From<ImportJobRow> for ImportJobResponse {
    fn from(row: ImportJobRow) -> Self {
        let progress = if row.total > 0 {
            (row.processed + row.failed) as f64 / row.total as f64
        } else {
            0.0
        };
        ImportJobResponse {
            id: row.id,
            entity: row.entity,
            status: row.status,
            progress,
            stats: ImportStats {
                total: row.total,
                processed: row.processed,
                failed: row.failed,
            },
            created_at: row.created_at,
        }
    }
}

impl From<ImportErrorRow> for ImportErrorResponse {
    fn from(row: ImportErrorRow) -> Self {
        ImportErrorResponse {
            row: row.row_index,
            error: row.error_message,
        }
    }
}
