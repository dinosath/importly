use async_trait::async_trait;
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

/// Describes a field on an entity.
#[derive(Debug, Clone, Serialize)]
pub struct EntityField {
    pub name: String,
    pub field_type: String,
    pub required: bool,
}

/// Trait for pluggable per-entity import handlers.
///
/// Implement this for each entity type (Customer, Order, etc.) to define
/// validation rules and persistence logic.
#[async_trait]
pub trait ImportHandler: Send + Sync {
    /// The entity name this handler processes (e.g., "Customer").
    fn entity(&self) -> &'static str;

    /// The fields this entity expects. Used for the mapping UI.
    fn fields(&self) -> Vec<EntityField>;

    /// Validate a single normalized record.
    /// Returns Ok(()) if valid, or Err with a list of error messages.
    fn validate(&self, value: &serde_json::Value) -> Result<(), Vec<String>>;

    /// Persist a single validated record.
    async fn persist(
        &self,
        value: serde_json::Value,
        pool: &PgPool,
    ) -> Result<(), String>;
}

// --- Customer Handler ---

pub struct CustomerHandler;

#[async_trait]
impl ImportHandler for CustomerHandler {
    fn entity(&self) -> &'static str {
        "Customer"
    }

    fn fields(&self) -> Vec<EntityField> {
        vec![
            EntityField { name: "name".into(), field_type: "string".into(), required: true },
            EntityField { name: "email".into(), field_type: "string".into(), required: true },
            EntityField { name: "external_id".into(), field_type: "string".into(), required: false },
        ]
    }

    fn validate(&self, value: &serde_json::Value) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();

        match value.get("name").and_then(|v| v.as_str()) {
            None | Some("") => errors.push("name is required".to_string()),
            _ => {}
        }

        match value.get("email").and_then(|v| v.as_str()) {
            None | Some("") => errors.push("email is required".to_string()),
            Some(email) => {
                if !email.contains('@') {
                    errors.push("email must contain @".to_string());
                }
            }
        }

        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    async fn persist(
        &self,
        value: serde_json::Value,
        pool: &PgPool,
    ) -> Result<(), String> {
        let name = value["name"].as_str().unwrap_or_default();
        let email = value["email"].as_str().unwrap_or_default();
        let external_id = value.get("external_id").and_then(|v| v.as_str());

        sqlx::query(
            "INSERT INTO customers (id, name, email, external_id) VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO UPDATE SET name = $2, email = $3, external_id = $4",
        )
        .bind(Uuid::new_v4())
        .bind(name)
        .bind(email)
        .bind(external_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(())
    }
}
