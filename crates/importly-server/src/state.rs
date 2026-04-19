use std::collections::HashMap;
use std::sync::Arc;

use sqlx::PgPool;

use crate::handler::{CustomerHandler, ImportHandler};

pub struct AppState {
    pub pool: PgPool,
    pub handlers: HashMap<String, Arc<dyn ImportHandler>>,
}

impl AppState {
    pub fn new(pool: PgPool) -> Self {
        let mut handlers: HashMap<String, Arc<dyn ImportHandler>> = HashMap::new();
        handlers.insert("Customer".to_string(), Arc::new(CustomerHandler));

        Self { pool, handlers }
    }

    pub fn get_handler(&self, entity: &str) -> Option<Arc<dyn ImportHandler>> {
        self.handlers.get(entity).cloned()
    }
}
