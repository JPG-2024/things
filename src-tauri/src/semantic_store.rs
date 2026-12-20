use std::collections::{HashMap, HashSet};
use std::sync::Once;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::web_store::get_db;

static REGISTER_EXTENSION: Once = Once::new();

/// Registers the sqlite-vec entrypoint for every connection opened afterwards.
/// `sqlite3_auto_extension` is process-global, so this must run before
/// `Connection::open` / `Connection::open_in_memory`.
pub fn register_extension() {
    REGISTER_EXTENSION.call_once(|| unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite_vec::sqlite3_vec_init as *const (),
        )));
    });
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SemanticKind {
    Category,
    Profile,
}

impl SemanticKind {
    fn label(self) -> &'static str {
        match self {
            SemanticKind::Category => "category",
            SemanticKind::Profile => "profile",
        }
    }

    fn samples_table(self) -> &'static str {
        match self {
            SemanticKind::Category => "category_embedding_samples",
            SemanticKind::Profile => "profile_embedding_samples",
        }
    }

    fn owner_column(self) -> &'static str {
        match self {
            SemanticKind::Category => "category_id",
            SemanticKind::Profile => "profile_id",
        }
    }

    fn vectors_table(self) -> &'static str {
        match self {
            SemanticKind::Category => "category_embedding_vectors",
            SemanticKind::Profile => "profile_embedding_vectors",
        }
    }

    fn vec_table(self) -> &'static str {
        match self {
            SemanticKind::Category => "category_embeddings",
            SemanticKind::Profile => "profile_embeddings",
        }
    }
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

fn encode_embedding(values: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(values.len() * 4);
    for value in values {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

fn decode_embedding(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() % 4 != 0 {
        return Err(format!("Invalid embedding BLOB length: {}", bytes.len()));
    }
    Ok(bytes
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
        .collect())
}

fn normalize_vector(vector: &[f32]) -> Vec<f32> {
    let norm = vector
        .iter()
        .map(|value| (*value as f64) * (*value as f64))
        .sum::<f64>()
        .sqrt();
    if norm <= f64::EPSILON || !norm.is_finite() {
        return vec![0.0; vector.len()];
    }
    vector
        .iter()
        .map(|value| (*value as f64 / norm) as f32)
        .collect()
}

fn validate_owner(kind: SemanticKind, owner_id: &str) -> Result<(), String> {
    if owner_id.trim().is_empty() {
        return Err(format!("{} id cannot be empty", kind.label()));
    }
    Ok(())
}

fn validate_sample_text(text: &str, text_norm: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("Sample text cannot be empty".to_string());
    }
    if text_norm.trim().is_empty() {
        return Err("Sample normalized text cannot be empty".to_string());
    }
    Ok(())
}

fn validate_model_name(model_name: &str) -> Result<(), String> {
    if model_name.trim().is_empty() {
        return Err("Embedding model name cannot be empty".to_string());
    }
    Ok(())
}

fn validate_embedding(embedding: &[f32], dimensions: i32) -> Result<(), String> {
    if dimensions <= 0 {
        return Err("Embedding dimensions must be positive".to_string());
    }
    if embedding.len() != dimensions as usize {
        return Err(format!(
            "Embedding length {} does not match declared dimensions {}",
            embedding.len(),
            dimensions
        ));
    }
    if embedding.iter().any(|value| !value.is_finite()) {
        return Err("Embedding contains non-finite values".to_string());
    }
    Ok(())
}

fn table_exists(conn: &Connection, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![name],
        |row| row.get(0),
    )
    .map_err(|error| format!("Failed to inspect table '{name}': {error}"))
}

fn parse_vec_dimension(sql: &str) -> Option<i32> {
    let start = sql.find("float[")? + "float[".len();
    let rest = &sql[start..];
    let end = rest.find(']')?;
    rest[..end].trim().parse::<i32>().ok()
}

fn existing_vec_dimension(conn: &Connection, table: &str) -> Result<Option<i32>, String> {
    let sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1",
            params![table],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to inspect vector table '{table}': {error}"))?;
    Ok(sql.and_then(|sql| parse_vec_dimension(&sql)))
}

pub fn ensure_semantic_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS category_embedding_samples (
            id INTEGER PRIMARY KEY,
            category_id TEXT NOT NULL,
            text TEXT NOT NULL,
            text_norm TEXT NOT NULL,
            embedding BLOB NOT NULL,
            model_name TEXT NOT NULL,
            dimensions INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE (category_id, text_norm)
        );
        CREATE INDEX IF NOT EXISTS idx_category_embedding_samples_category
            ON category_embedding_samples(category_id);

        CREATE TABLE IF NOT EXISTS category_embedding_vectors (
            id INTEGER PRIMARY KEY,
            category_id TEXT NOT NULL UNIQUE,
            embedding BLOB NOT NULL,
            model_name TEXT NOT NULL,
            dimensions INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS profile_embedding_samples (
            id INTEGER PRIMARY KEY,
            profile_id TEXT NOT NULL,
            text TEXT NOT NULL,
            text_norm TEXT NOT NULL,
            embedding BLOB NOT NULL,
            model_name TEXT NOT NULL,
            dimensions INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE (profile_id, text_norm)
        );
        CREATE INDEX IF NOT EXISTS idx_profile_embedding_samples_profile
            ON profile_embedding_samples(profile_id);

        CREATE TABLE IF NOT EXISTS profile_embedding_vectors (
            id INTEGER PRIMARY KEY,
            profile_id TEXT NOT NULL UNIQUE,
            embedding BLOB NOT NULL,
            model_name TEXT NOT NULL,
            dimensions INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );",
    )
    .map_err(|error| format!("Failed to create semantic embedding tables: {error}"))
}

pub fn ensure_vector_tables(
    conn: &Connection,
    kind: SemanticKind,
    dimensions: i32,
) -> Result<(), String> {
    if dimensions <= 0 {
        return Err("Embedding dimensions must be positive".to_string());
    }

    let vec_table = kind.vec_table();
    let existing = existing_vec_dimension(conn, vec_table)?;
    if existing == Some(dimensions) {
        return Ok(());
    }

    if existing.is_some() || table_exists(conn, vec_table)? {
        conn.execute_batch(&format!("DROP TABLE IF EXISTS {vec_table}"))
            .map_err(|error| format!("Failed to drop vector table '{vec_table}': {error}"))?;
    }

    conn.execute_batch(&format!(
        "CREATE VIRTUAL TABLE {vec_table} USING vec0(embedding float[{dimensions}] distance_metric=cosine)"
    ))
    .map_err(|error| format!("Failed to create vector table '{vec_table}': {error}"))?;

    rebuild_centroids_for_dimension(conn, kind, dimensions)?;
    Ok(())
}

struct StoredSampleVector {
    embedding: Vec<f32>,
    model_name: String,
    dimensions: i32,
}

fn load_owner_vectors(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
) -> Result<Vec<StoredSampleVector>, String> {
    let owner = kind.owner_column();
    let table = kind.samples_table();
    let sql = format!(
        "SELECT embedding, model_name, dimensions FROM {table} WHERE {owner} = ?1 ORDER BY id ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|error| format!("Failed to prepare sample vectors query: {error}"))?;
    let rows = stmt
        .query_map(params![owner_id], |row| {
            Ok((
                row.get::<_, Vec<u8>>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i32>(2)?,
            ))
        })
        .map_err(|error| format!("Failed to query sample vectors: {error}"))?;

    let mut vectors = Vec::new();
    for row in rows {
        let (blob, model_name, dimensions) =
            row.map_err(|error| format!("Failed to read sample vector: {error}"))?;
        let embedding = decode_embedding(&blob)?;
        if embedding.len() != dimensions as usize {
            return Err(format!(
                "Stored embedding length {} does not match its dimensions {}",
                embedding.len(),
                dimensions
            ));
        }
        vectors.push(StoredSampleVector {
            embedding,
            model_name,
            dimensions,
        });
    }
    Ok(vectors)
}

fn centroid_from_vectors(
    vectors: &[StoredSampleVector],
    dimensions: i32,
) -> Result<Vec<f32>, String> {
    if vectors.is_empty() {
        return Err("Cannot compute a centroid without samples".to_string());
    }
    let mut sum = vec![0.0f64; dimensions as usize];
    for vector in vectors {
        if vector.dimensions != dimensions || vector.embedding.len() != dimensions as usize {
            return Err(format!(
                "Mixed embedding dimensions in samples: expected {}, found {}",
                dimensions, vector.dimensions
            ));
        }
        let normalized = normalize_vector(&vector.embedding);
        for (index, value) in normalized.iter().enumerate() {
            sum[index] += *value as f64;
        }
    }
    let average: Vec<f32> = sum
        .iter()
        .map(|value| (value / vectors.len() as f64) as f32)
        .collect();
    let centroid = normalize_vector(&average);
    let norm = centroid
        .iter()
        .map(|value| (*value as f64) * (*value as f64))
        .sum::<f64>()
        .sqrt();
    if norm <= f64::EPSILON || !norm.is_finite() {
        return Err("Embedding centroid has zero norm".to_string());
    }
    Ok(centroid)
}

fn delete_owner_vector_row(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
) -> Result<(), String> {
    let owner = kind.owner_column();
    let vectors_table = kind.vectors_table();
    let vec_table = kind.vec_table();

    let existing_id: Option<i64> = conn
        .query_row(
            &format!("SELECT id FROM {vectors_table} WHERE {owner} = ?1"),
            params![owner_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to find centroid row: {error}"))?;

    if let Some(id) = existing_id {
        if table_exists(conn, vec_table)? {
            conn.execute(
                &format!("DELETE FROM {vec_table} WHERE rowid = ?1"),
                params![id],
            )
            .map_err(|error| format!("Failed to delete vector row from '{vec_table}': {error}"))?;
        }
        conn.execute(
            &format!("DELETE FROM {vectors_table} WHERE id = ?1"),
            params![id],
        )
        .map_err(|error| format!("Failed to delete centroid row: {error}"))?;
    }

    Ok(())
}

fn upsert_owner_vector(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
    centroid: &[f32],
    model_name: &str,
) -> Result<(), String> {
    let owner = kind.owner_column();
    let vectors_table = kind.vectors_table();
    let vec_table = kind.vec_table();
    let dimensions = centroid.len() as i32;
    let blob = encode_embedding(centroid);
    let now = now_millis();

    let existing_id: Option<i64> = conn
        .query_row(
            &format!("SELECT id FROM {vectors_table} WHERE {owner} = ?1"),
            params![owner_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to look up centroid row: {error}"))?;

    let rowid = if let Some(id) = existing_id {
        conn.execute(
            &format!(
                "UPDATE {vectors_table}
                 SET embedding = ?1, model_name = ?2, dimensions = ?3, updated_at = ?4
                 WHERE id = ?5"
            ),
            params![blob, model_name, dimensions, now, id],
        )
        .map_err(|error| format!("Failed to update centroid row: {error}"))?;
        id
    } else {
        conn.execute(
            &format!(
                "INSERT INTO {vectors_table} ({owner}, embedding, model_name, dimensions, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)"
            ),
            params![owner_id, blob, model_name, dimensions, now],
        )
        .map_err(|error| format!("Failed to insert centroid row: {error}"))?;
        conn.last_insert_rowid()
    };

    let vec_blob = encode_embedding(centroid);
    conn.execute(
        &format!("DELETE FROM {vec_table} WHERE rowid = ?1"),
        params![rowid],
    )
    .map_err(|error| format!("Failed to clear old vector row: {error}"))?;
    conn.execute(
        &format!("INSERT INTO {vec_table} (rowid, embedding) VALUES (?1, ?2)"),
        params![rowid, vec_blob],
    )
    .map_err(|error| format!("Failed to insert vector row into '{vec_table}': {error}"))?;

    Ok(())
}

fn rebuild_centroids_for_dimension(
    conn: &Connection,
    kind: SemanticKind,
    dimensions: i32,
) -> Result<(), String> {
    let owner = kind.owner_column();
    let samples_table = kind.samples_table();
    let vectors_table = kind.vectors_table();

    conn.execute(&format!("DELETE FROM {vectors_table}"), [])
        .map_err(|error| format!("Failed to clear centroid rows: {error}"))?;

    let mut stmt = conn
        .prepare(&format!(
            "SELECT DISTINCT {owner} FROM {samples_table}
             WHERE dimensions = ?1 ORDER BY {owner} ASC"
        ))
        .map_err(|error| format!("Failed to prepare owner query: {error}"))?;
    let owners: Vec<String> = stmt
        .query_map(params![dimensions], |row| row.get(0))
        .map_err(|error| format!("Failed to query owners: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read owners: {error}"))?;

    for owner_id in owners {
        let all_vectors = load_owner_vectors(conn, kind, &owner_id)?;
        let matching: Vec<StoredSampleVector> = all_vectors
            .into_iter()
            .filter(|vector| vector.dimensions == dimensions)
            .collect();
        if matching.is_empty() {
            continue;
        }
        let centroid = centroid_from_vectors(&matching, dimensions)?;
        let model_name = matching
            .last()
            .map(|vector| vector.model_name.clone())
            .unwrap_or_default();
        upsert_owner_vector(conn, kind, &owner_id, &centroid, &model_name)?;
    }

    Ok(())
}

fn recompute_owner_centroid(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
) -> Result<(), String> {
    let vectors = load_owner_vectors(conn, kind, owner_id)?;
    if vectors.is_empty() {
        delete_owner_vector_row(conn, kind, owner_id)?;
        return Ok(());
    }

    let dimensions = vectors[0].dimensions;
    if vectors.iter().any(|vector| vector.dimensions != dimensions) {
        return Err(format!(
            "Mixed embedding dimensions for {} '{}'; recalculate its samples",
            kind.label(),
            owner_id
        ));
    }

    ensure_vector_tables(conn, kind, dimensions)?;
    let centroid = centroid_from_vectors(&vectors, dimensions)?;
    let model_name = vectors
        .last()
        .map(|vector| vector.model_name.clone())
        .unwrap_or_default();
    upsert_owner_vector(conn, kind, owner_id, &centroid, &model_name)
}

pub(crate) fn add_sample(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
    text: &str,
    text_norm: &str,
    embedding: &[f32],
    model_name: &str,
    dimensions: i32,
) -> Result<bool, String> {
    validate_owner(kind, owner_id)?;
    validate_sample_text(text, text_norm)?;
    validate_model_name(model_name)?;
    validate_embedding(embedding, dimensions)?;

    let owner = kind.owner_column();
    let samples_table = kind.samples_table();

    let duplicate: bool = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) > 0 FROM {samples_table}
                 WHERE {owner} = ?1 AND text_norm = ?2"
            ),
            params![owner_id, text_norm],
            |row| row.get(0),
        )
        .map_err(|error| format!("Failed to check duplicate sample: {error}"))?;
    if duplicate {
        return Ok(false);
    }

    let mut stmt = conn
        .prepare(&format!(
            "SELECT DISTINCT dimensions FROM {samples_table} WHERE {owner} = ?1"
        ))
        .map_err(|error| format!("Failed to prepare dimension check: {error}"))?;
    let existing_dimensions: Vec<i32> = stmt
        .query_map(params![owner_id], |row| row.get(0))
        .map_err(|error| format!("Failed to query sample dimensions: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read sample dimensions: {error}"))?;
    drop(stmt);

    if existing_dimensions
        .iter()
        .any(|existing| *existing != dimensions)
    {
        return Err(format!(
            "Embedding dimensions mismatch for {} '{}': stored {:?}, received {}",
            kind.label(),
            owner_id,
            existing_dimensions,
            dimensions
        ));
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("Failed to start sample transaction: {error}"))?;
    let blob = encode_embedding(embedding);
    let now = now_millis();
    tx.execute(
        &format!(
            "INSERT INTO {samples_table}
                ({owner}, text, text_norm, embedding, model_name, dimensions, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)"
        ),
        params![owner_id, text, text_norm, blob, model_name, dimensions, now],
    )
    .map_err(|error| format!("Failed to insert embedding sample: {error}"))?;

    recompute_owner_centroid(&tx, kind, owner_id)?;
    tx.commit()
        .map_err(|error| format!("Failed to commit embedding sample: {error}"))?;
    Ok(true)
}

pub(crate) fn recalculate_owner(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
    samples: Option<Vec<SemanticSampleInput>>,
) -> Result<(), String> {
    validate_owner(kind, owner_id)?;
    let owner = kind.owner_column();
    let samples_table = kind.samples_table();

    match samples {
        Some(inputs) => {
            let mut seen = HashSet::new();
            let mut deduped = Vec::new();
            let mut expected_dimensions: Option<i32> = None;
            for input in inputs {
                validate_sample_text(&input.text, &input.text_norm)?;
                validate_model_name(&input.model_name)?;
                validate_embedding(&input.embedding, input.dimensions)?;
                if let Some(expected) = expected_dimensions {
                    if expected != input.dimensions {
                        return Err(format!(
                            "Sample embeddings for {} '{}' have mixed dimensions: {} and {}",
                            kind.label(),
                            owner_id,
                            expected,
                            input.dimensions
                        ));
                    }
                } else {
                    expected_dimensions = Some(input.dimensions);
                }
                if seen.insert(input.text_norm.clone()) {
                    deduped.push(input);
                }
            }

            let tx = conn
                .unchecked_transaction()
                .map_err(|error| format!("Failed to start sample rebuild: {error}"))?;
            tx.execute(
                &format!("DELETE FROM {samples_table} WHERE {owner} = ?1"),
                params![owner_id],
            )
            .map_err(|error| format!("Failed to clear samples: {error}"))?;

            let now = now_millis();
            for input in &deduped {
                tx.execute(
                    &format!(
                        "INSERT INTO {samples_table}
                            ({owner}, text, text_norm, embedding, model_name, dimensions, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)"
                    ),
                    params![
                        owner_id,
                        input.text,
                        input.text_norm,
                        encode_embedding(&input.embedding),
                        input.model_name,
                        input.dimensions,
                        now
                    ],
                )
                .map_err(|error| format!("Failed to insert rebuilt sample: {error}"))?;
            }

            if let Some(dimensions) = expected_dimensions {
                ensure_vector_tables(&tx, kind, dimensions)?;
            }
            recompute_owner_centroid(&tx, kind, owner_id)?;
            tx.commit()
                .map_err(|error| format!("Failed to commit sample rebuild: {error}"))?;
            Ok(())
        }
        None => {
            let tx = conn
                .unchecked_transaction()
                .map_err(|error| format!("Failed to start centroid recalculation: {error}"))?;
            recompute_owner_centroid(&tx, kind, owner_id)?;
            tx.commit()
                .map_err(|error| format!("Failed to commit centroid recalculation: {error}"))?;
            Ok(())
        }
    }
}

pub(crate) fn remove_sample(
    conn: &Connection,
    kind: SemanticKind,
    sample_id: i64,
) -> Result<bool, String> {
    let owner = kind.owner_column();
    let samples_table = kind.samples_table();
    let owner_id: Option<String> = conn
        .query_row(
            &format!("SELECT {owner} FROM {samples_table} WHERE id = ?1"),
            params![sample_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to look up sample: {error}"))?;

    let Some(owner_id) = owner_id else {
        return Ok(false);
    };

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| format!("Failed to start sample removal: {error}"))?;
    tx.execute(
        &format!("DELETE FROM {samples_table} WHERE id = ?1"),
        params![sample_id],
    )
    .map_err(|error| format!("Failed to delete sample: {error}"))?;
    recompute_owner_centroid(&tx, kind, &owner_id)?;
    tx.commit()
        .map_err(|error| format!("Failed to commit sample removal: {error}"))?;
    Ok(true)
}

struct SampleRow {
    id: i64,
    owner_id: String,
    text: String,
    text_norm: String,
    model_name: String,
    dimensions: i32,
    created_at: i64,
}

fn query_samples(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: Option<&str>,
) -> Result<Vec<SampleRow>, String> {
    let owner = kind.owner_column();
    let samples_table = kind.samples_table();
    let filter = if owner_id.is_some() {
        format!("WHERE {owner} = ?1")
    } else {
        String::new()
    };
    let sql = format!(
        "SELECT id, {owner}, text, text_norm, model_name, dimensions, created_at
         FROM {samples_table} {filter}
         ORDER BY created_at DESC, id DESC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|error| format!("Failed to prepare samples list: {error}"))?;

    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<SampleRow> {
        Ok(SampleRow {
            id: row.get(0)?,
            owner_id: row.get(1)?,
            text: row.get(2)?,
            text_norm: row.get(3)?,
            model_name: row.get(4)?,
            dimensions: row.get(5)?,
            created_at: row.get(6)?,
        })
    };

    let rows = if let Some(owner_id) = owner_id {
        stmt.query_map(params![owner_id], map_row)
            .map_err(|error| format!("Failed to query samples: {error}"))?
            .collect::<Result<Vec<_>, _>>()
    } else {
        stmt.query_map([], map_row)
            .map_err(|error| format!("Failed to query samples: {error}"))?
            .collect::<Result<Vec<_>, _>>()
    };

    rows.map_err(|error| format!("Failed to read samples: {error}"))
}

pub(crate) fn search_similar_owners(
    conn: &Connection,
    kind: SemanticKind,
    embeddings: &[Vec<f32>],
    limit: Option<usize>,
) -> Result<Vec<(String, f64)>, String> {
    if embeddings.is_empty() {
        return Ok(Vec::new());
    }
    let k = limit.unwrap_or(10);
    if k == 0 {
        return Ok(Vec::new());
    }
    let dimensions = embeddings[0].len() as i32;
    if dimensions <= 0 {
        return Err("Query embedding cannot be empty".to_string());
    }
    if embeddings
        .iter()
        .any(|embedding| embedding.len() as i32 != dimensions)
    {
        return Err("Query embeddings must all have the same dimension".to_string());
    }
    if embeddings
        .iter()
        .any(|embedding| embedding.iter().any(|value| !value.is_finite()))
    {
        return Err("Query embedding contains non-finite values".to_string());
    }

    ensure_vector_tables(conn, kind, dimensions)?;

    let vec_table = kind.vec_table();
    let vectors_table = kind.vectors_table();
    let owner = kind.owner_column();

    let mut best: HashMap<String, f64> = HashMap::new();
    let mut search_stmt = conn
        .prepare(&format!(
            "SELECT rowid, distance FROM {vec_table}
             WHERE embedding MATCH ?1 AND k = ?2
             ORDER BY distance"
        ))
        .map_err(|error| format!("Failed to prepare KNN query: {error}"))?;
    let mut owner_stmt = conn
        .prepare(&format!(
            "SELECT {owner} FROM {vectors_table} WHERE id = ?1"
        ))
        .map_err(|error| format!("Failed to prepare owner lookup: {error}"))?;

    for embedding in embeddings {
        let query = encode_embedding(&normalize_vector(embedding));
        let rows = search_stmt
            .query_map(params![query, k as i64], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, f64>(1)?))
            })
            .map_err(|error| format!("Failed to run KNN query: {error}"))?;

        for row in rows {
            let (rowid, distance) =
                row.map_err(|error| format!("Failed to read KNN row: {error}"))?;
            let owner_id: Option<String> = owner_stmt
                .query_row(params![rowid], |row| row.get(0))
                .optional()
                .map_err(|error| format!("Failed to resolve KNN owner: {error}"))?;
            if let Some(owner_id) = owner_id {
                best.entry(owner_id)
                    .and_modify(|current| {
                        if distance < *current {
                            *current = distance;
                        }
                    })
                    .or_insert(distance);
            }
        }
    }

    let mut ranked: Vec<(String, f64)> = best.into_iter().collect();
    ranked.sort_by(|a, b| {
        a.1.partial_cmp(&b.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    ranked.truncate(k);
    Ok(ranked)
}

pub fn delete_semantic_owner_vectors(
    conn: &Connection,
    kind: SemanticKind,
    owner_id: &str,
) -> Result<(), String> {
    delete_owner_vector_row(conn, kind, owner_id)?;
    let owner = kind.owner_column();
    let samples_table = kind.samples_table();
    conn.execute(
        &format!("DELETE FROM {samples_table} WHERE {owner} = ?1"),
        params![owner_id],
    )
    .map_err(|error| format!("Failed to delete embedding samples: {error}"))?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSampleInput {
    pub text: String,
    pub text_norm: String,
    pub embedding: Vec<f32>,
    pub model_name: String,
    pub dimensions: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryEmbeddingSampleRecord {
    pub id: i64,
    pub category_id: String,
    pub text: String,
    pub text_norm: String,
    pub model_name: String,
    pub dimensions: i32,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileEmbeddingSampleRecord {
    pub id: i64,
    pub profile_id: String,
    pub text: String,
    pub text_norm: String,
    pub model_name: String,
    pub dimensions: i32,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategorySimilarityResult {
    pub category_id: String,
    pub distance: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSimilarityResult {
    pub profile_id: String,
    pub distance: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticModelCounts {
    pub total: i64,
    pub matching: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticModelStatus {
    pub categories: SemanticModelCounts,
    pub profiles: SemanticModelCounts,
}

fn model_counts(
    conn: &Connection,
    kind: SemanticKind,
    model_name: &str,
    dimensions: i32,
) -> Result<SemanticModelCounts, String> {
    let table = kind.samples_table();
    let (total, matching): (i64, i64) = conn
        .query_row(
            &format!(
                "SELECT COUNT(*),
                        COALESCE(SUM(CASE WHEN model_name = ?1 AND dimensions = ?2 THEN 1 ELSE 0 END), 0)
                 FROM {table}"
            ),
            params![model_name, dimensions],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("Failed to compute semantic model status: {error}"))?;
    Ok(SemanticModelCounts { total, matching })
}

fn category_samples(conn: &Connection, owner_id: Option<&str>) -> Result<Vec<SampleRow>, String> {
    query_samples(conn, SemanticKind::Category, owner_id)
}

fn profile_samples(conn: &Connection, owner_id: Option<&str>) -> Result<Vec<SampleRow>, String> {
    query_samples(conn, SemanticKind::Profile, owner_id)
}

#[tauri::command]
pub async fn list_category_embedding_samples(
    app: AppHandle,
    category_id: String,
) -> Result<Vec<CategoryEmbeddingSampleRecord>, String> {
    let conn = get_db(&app)?;
    Ok(category_samples(&conn, Some(&category_id))?
        .into_iter()
        .map(|row| CategoryEmbeddingSampleRecord {
            id: row.id,
            category_id: row.owner_id,
            text: row.text,
            text_norm: row.text_norm,
            model_name: row.model_name,
            dimensions: row.dimensions,
            created_at: row.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn list_all_category_embedding_samples(
    app: AppHandle,
) -> Result<Vec<CategoryEmbeddingSampleRecord>, String> {
    let conn = get_db(&app)?;
    Ok(category_samples(&conn, None)?
        .into_iter()
        .map(|row| CategoryEmbeddingSampleRecord {
            id: row.id,
            category_id: row.owner_id,
            text: row.text,
            text_norm: row.text_norm,
            model_name: row.model_name,
            dimensions: row.dimensions,
            created_at: row.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn list_profile_embedding_samples(
    app: AppHandle,
    profile_id: String,
) -> Result<Vec<ProfileEmbeddingSampleRecord>, String> {
    let conn = get_db(&app)?;
    Ok(profile_samples(&conn, Some(&profile_id))?
        .into_iter()
        .map(|row| ProfileEmbeddingSampleRecord {
            id: row.id,
            profile_id: row.owner_id,
            text: row.text,
            text_norm: row.text_norm,
            model_name: row.model_name,
            dimensions: row.dimensions,
            created_at: row.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn list_all_profile_embedding_samples(
    app: AppHandle,
) -> Result<Vec<ProfileEmbeddingSampleRecord>, String> {
    let conn = get_db(&app)?;
    Ok(profile_samples(&conn, None)?
        .into_iter()
        .map(|row| ProfileEmbeddingSampleRecord {
            id: row.id,
            profile_id: row.owner_id,
            text: row.text,
            text_norm: row.text_norm,
            model_name: row.model_name,
            dimensions: row.dimensions,
            created_at: row.created_at,
        })
        .collect())
}

#[tauri::command]
pub async fn add_category_embedding_sample(
    app: AppHandle,
    category_id: String,
    text: String,
    text_norm: String,
    embedding: Vec<f32>,
    model_name: String,
    dimensions: i32,
) -> Result<bool, String> {
    let conn = get_db(&app)?;
    add_sample(
        &conn,
        SemanticKind::Category,
        &category_id,
        &text,
        &text_norm,
        &embedding,
        &model_name,
        dimensions,
    )
}

#[tauri::command]
pub async fn add_profile_embedding_sample(
    app: AppHandle,
    profile_id: String,
    text: String,
    text_norm: String,
    embedding: Vec<f32>,
    model_name: String,
    dimensions: i32,
) -> Result<bool, String> {
    let conn = get_db(&app)?;
    add_sample(
        &conn,
        SemanticKind::Profile,
        &profile_id,
        &text,
        &text_norm,
        &embedding,
        &model_name,
        dimensions,
    )
}

#[tauri::command]
pub async fn remove_category_embedding_sample(app: AppHandle, id: i64) -> Result<bool, String> {
    let conn = get_db(&app)?;
    remove_sample(&conn, SemanticKind::Category, id)
}

#[tauri::command]
pub async fn remove_profile_embedding_sample(app: AppHandle, id: i64) -> Result<bool, String> {
    let conn = get_db(&app)?;
    remove_sample(&conn, SemanticKind::Profile, id)
}

#[tauri::command]
pub async fn recalculate_category_embedding(
    app: AppHandle,
    category_id: String,
    samples: Option<Vec<SemanticSampleInput>>,
) -> Result<(), String> {
    let conn = get_db(&app)?;
    recalculate_owner(&conn, SemanticKind::Category, &category_id, samples)
}

#[tauri::command]
pub async fn recalculate_profile_embedding(
    app: AppHandle,
    profile_id: String,
    samples: Option<Vec<SemanticSampleInput>>,
) -> Result<(), String> {
    let conn = get_db(&app)?;
    recalculate_owner(&conn, SemanticKind::Profile, &profile_id, samples)
}

#[tauri::command]
pub async fn search_similar_categories(
    app: AppHandle,
    embeddings: Vec<Vec<f32>>,
    limit: Option<usize>,
) -> Result<Vec<CategorySimilarityResult>, String> {
    let conn = get_db(&app)?;
    Ok(
        search_similar_owners(&conn, SemanticKind::Category, &embeddings, limit)?
            .into_iter()
            .map(|(category_id, distance)| CategorySimilarityResult {
                category_id,
                distance,
            })
            .collect(),
    )
}

#[tauri::command]
pub async fn search_similar_profiles(
    app: AppHandle,
    embeddings: Vec<Vec<f32>>,
    limit: Option<usize>,
) -> Result<Vec<ProfileSimilarityResult>, String> {
    let conn = get_db(&app)?;
    Ok(
        search_similar_owners(&conn, SemanticKind::Profile, &embeddings, limit)?
            .into_iter()
            .map(|(profile_id, distance)| ProfileSimilarityResult {
                profile_id,
                distance,
            })
            .collect(),
    )
}

#[tauri::command]
pub async fn get_semantic_model_status(
    app: AppHandle,
    model_name: String,
    dimensions: i32,
) -> Result<SemanticModelStatus, String> {
    let conn = get_db(&app)?;
    Ok(SemanticModelStatus {
        categories: model_counts(&conn, SemanticKind::Category, &model_name, dimensions)?,
        profiles: model_counts(&conn, SemanticKind::Profile, &model_name, dimensions)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn in_memory_db() -> Connection {
        register_extension();
        let conn = Connection::open_in_memory().expect("open in-memory db");
        ensure_semantic_tables(&conn).expect("ensure semantic tables");
        conn
    }

    fn sample(text: &str, embedding: Vec<f32>) -> SemanticSampleInput {
        let dimensions = embedding.len() as i32;
        SemanticSampleInput {
            text: text.to_string(),
            text_norm: text.to_lowercase(),
            embedding,
            model_name: "bge-m3".to_string(),
            dimensions,
        }
    }

    fn centroid_for(conn: &Connection, kind: SemanticKind, owner_id: &str) -> Vec<f32> {
        let owner = kind.owner_column();
        let table = kind.vectors_table();
        let blob: Vec<u8> = conn
            .query_row(
                &format!("SELECT embedding FROM {table} WHERE {owner} = ?1"),
                params![owner_id],
                |row| row.get(0),
            )
            .expect("centroid row");
        decode_embedding(&blob).expect("decode centroid")
    }

    fn vector_count(conn: &Connection, kind: SemanticKind) -> i64 {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM {}", kind.vectors_table()),
            [],
            |row| row.get(0),
        )
        .expect("count centroids")
    }

    fn vec_row_count(conn: &Connection, kind: SemanticKind) -> i64 {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM {}", kind.vec_table()),
            [],
            |row| row.get(0),
        )
        .expect("count vec rows")
    }

    fn assert_close(actual: f32, expected: f32) {
        assert!(
            (actual - expected).abs() < 1e-4,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn add_sample_normalizes_centroid_and_deduplicates_by_text_norm() {
        let conn = in_memory_db();

        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[3.0, 0.0],
            "bge-m3",
            2
        )
        .expect("add first"));
        assert!(
            !add_sample(
                &conn,
                SemanticKind::Category,
                "cat-a",
                "ALPHA",
                "alpha",
                &[0.0, 4.0],
                "bge-m3",
                2
            )
            .expect("duplicate"),
            "same text_norm must be ignored"
        );

        let samples = query_samples(&conn, SemanticKind::Category, Some("cat-a")).expect("list");
        assert_eq!(samples.len(), 1);

        let centroid = centroid_for(&conn, SemanticKind::Category, "cat-a");
        assert_close(centroid[0], 1.0);
        assert_close(centroid[1], 0.0);

        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Beta",
            "beta",
            &[0.0, 5.0],
            "bge-m3",
            2
        )
        .expect("add second"));
        let centroid = centroid_for(&conn, SemanticKind::Category, "cat-a");
        let expected = 1.0 / 2.0_f32.sqrt();
        assert_close(centroid[0], expected);
        assert_close(centroid[1], expected);
        assert_eq!(vec_row_count(&conn, SemanticKind::Category), 1);
    }

    #[test]
    fn add_sample_validates_inputs() {
        let conn = in_memory_db();

        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "",
            "text",
            "text",
            &[1.0, 0.0],
            "bge-m3",
            2
        )
        .is_err());
        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "   ",
            "text",
            &[1.0, 0.0],
            "bge-m3",
            2
        )
        .is_err());
        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "text",
            "text",
            &[1.0, 0.0],
            "bge-m3",
            3
        )
        .is_err());
        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "text",
            "text",
            &[],
            "bge-m3",
            0
        )
        .is_err());
    }

    #[test]
    fn remove_sample_recalculates_and_removing_last_drops_vector() {
        let conn = in_memory_db();
        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[1.0, 0.0],
            "bge-m3",
            2
        )
        .expect("add alpha"));
        assert!(add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Beta",
            "beta",
            &[0.0, 1.0],
            "bge-m3",
            2
        )
        .expect("add beta"));

        let samples = query_samples(&conn, SemanticKind::Category, Some("cat-a")).expect("list");
        let alpha = samples
            .iter()
            .find(|row| row.text_norm == "alpha")
            .expect("alpha row");
        assert!(remove_sample(&conn, SemanticKind::Category, alpha.id).expect("remove alpha"));

        let centroid = centroid_for(&conn, SemanticKind::Category, "cat-a");
        assert_close(centroid[0], 0.0);
        assert_close(centroid[1], 1.0);

        let remaining = query_samples(&conn, SemanticKind::Category, Some("cat-a")).expect("list");
        assert_eq!(remaining.len(), 1);
        assert!(
            remove_sample(&conn, SemanticKind::Category, remaining[0].id).expect("remove beta")
        );

        assert_eq!(vector_count(&conn, SemanticKind::Category), 0);
        assert_eq!(vec_row_count(&conn, SemanticKind::Category), 0);
        assert!(remove_sample(&conn, SemanticKind::Category, remaining[0].id).is_ok());
        assert!(!remove_sample(&conn, SemanticKind::Category, remaining[0].id).expect("missing"));
    }

    #[test]
    fn recalculate_with_samples_replaces_and_without_recomputes_from_stored() {
        let conn = in_memory_db();
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[1.0, 0.0],
            "bge-m3",
            2,
        )
        .expect("add alpha");

        recalculate_owner(
            &conn,
            SemanticKind::Category,
            "cat-a",
            Some(vec![
                sample("Beta", vec![0.0, 2.0]),
                sample("Gamma", vec![0.0, 4.0]),
                sample("BEta", vec![0.0, 1.0]),
            ]),
        )
        .expect("recalculate with samples");

        let samples = query_samples(&conn, SemanticKind::Category, Some("cat-a")).expect("list");
        let norms: Vec<&str> = samples.iter().map(|row| row.text_norm.as_str()).collect();
        assert!(norms.contains(&"beta"));
        assert!(norms.contains(&"gamma"));
        assert!(!norms.contains(&"alpha"));
        assert_eq!(samples.len(), 2, "duplicate text_norm is collapsed");

        let centroid = centroid_for(&conn, SemanticKind::Category, "cat-a");
        assert_close(centroid[0], 0.0);
        assert_close(centroid[1], 1.0);

        let owner = SemanticKind::Category.owner_column();
        let vectors = SemanticKind::Category.vectors_table();
        conn.execute(
            &format!("DELETE FROM {vectors} WHERE {owner} = 'cat-a'"),
            [],
        )
        .expect("drop centroid");
        recalculate_owner(&conn, SemanticKind::Category, "cat-a", None).expect("recalculate");
        assert_eq!(vector_count(&conn, SemanticKind::Category), 1);

        recalculate_owner(&conn, SemanticKind::Category, "cat-a", Some(vec![]))
            .expect("clear samples");
        let samples = query_samples(&conn, SemanticKind::Category, Some("cat-a")).expect("list");
        assert!(samples.is_empty());
        assert_eq!(vector_count(&conn, SemanticKind::Category), 0);
        assert_eq!(vec_row_count(&conn, SemanticKind::Category), 0);
    }

    #[test]
    fn search_isolates_categories_profiles_and_aggregates_keywords() {
        let conn = in_memory_db();
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[1.0, 0.0],
            "bge-m3",
            2,
        )
        .expect("add cat-a");
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-b",
            "Beta",
            "beta",
            &[0.0, 1.0],
            "bge-m3",
            2,
        )
        .expect("add cat-b");
        add_sample(
            &conn,
            SemanticKind::Profile,
            "cat-a",
            "Profile A",
            "profile a",
            &[1.0, 0.0],
            "bge-m3",
            2,
        )
        .expect("add profile");

        let results = search_similar_owners(
            &conn,
            SemanticKind::Category,
            &[vec![1.0, 0.0], vec![0.0, 1.0]],
            Some(10),
        )
        .expect("search categories");
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].0, "cat-a");
        assert_close(results[0].1 as f32, 0.0);
        assert_eq!(results[1].0, "cat-b");
        assert_close(results[1].1 as f32, 0.0);

        let single =
            search_similar_owners(&conn, SemanticKind::Category, &[vec![1.0, 0.0]], Some(10))
                .expect("search single");
        assert_eq!(single[0].0, "cat-a");
        assert_close(single[0].1 as f32, 0.0);
        assert_eq!(single[1].0, "cat-b");
        assert_close(single[1].1 as f32, 1.0);

        let profiles =
            search_similar_owners(&conn, SemanticKind::Profile, &[vec![1.0, 0.0]], Some(10))
                .expect("search profiles");
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].0, "cat-a");

        let limited =
            search_similar_owners(&conn, SemanticKind::Category, &[vec![1.0, 0.0]], Some(1))
                .expect("search limited");
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].0, "cat-a");
    }

    #[test]
    fn model_status_counts_matching_samples_per_kind() {
        let conn = in_memory_db();
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[1.0, 0.0],
            "bge-m3",
            2,
        )
        .expect("add category");
        add_sample(
            &conn,
            SemanticKind::Profile,
            "profile-a",
            "Profile",
            "profile",
            &[1.0, 0.0],
            "other-model",
            2,
        )
        .expect("add profile");

        let categories =
            model_counts(&conn, SemanticKind::Category, "bge-m3", 2).expect("category status");
        assert_eq!((categories.total, categories.matching), (1, 1));

        let categories_stale =
            model_counts(&conn, SemanticKind::Category, "bge-m3", 3).expect("stale status");
        assert_eq!((categories_stale.total, categories_stale.matching), (1, 0));

        let profiles =
            model_counts(&conn, SemanticKind::Profile, "bge-m3", 2).expect("profile status");
        assert_eq!((profiles.total, profiles.matching), (1, 0));
    }

    #[test]
    fn delete_owner_clears_samples_and_vectors() {
        let conn = in_memory_db();
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[1.0, 0.0],
            "bge-m3",
            2,
        )
        .expect("add category");
        add_sample(
            &conn,
            SemanticKind::Profile,
            "cat-a",
            "Profile",
            "profile",
            &[1.0, 0.0],
            "bge-m3",
            2,
        )
        .expect("add profile");

        delete_semantic_owner_vectors(&conn, SemanticKind::Category, "cat-a")
            .expect("delete category owner");
        assert!(query_samples(&conn, SemanticKind::Category, Some("cat-a"))
            .expect("list")
            .is_empty());
        assert_eq!(vector_count(&conn, SemanticKind::Category), 0);
        assert_eq!(vec_row_count(&conn, SemanticKind::Category), 0);

        assert_eq!(
            query_samples(&conn, SemanticKind::Profile, Some("cat-a"))
                .expect("list")
                .len(),
            1,
            "profile samples stay isolated"
        );
        assert_eq!(vector_count(&conn, SemanticKind::Profile), 1);
    }

    #[test]
    fn dimension_change_rebuilds_vector_table_and_centroids() {
        let conn = in_memory_db();
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-a",
            "Alpha",
            "alpha",
            &[1.0, 0.0, 0.0],
            "bge-m3",
            3,
        )
        .expect("add cat-a");
        add_sample(
            &conn,
            SemanticKind::Category,
            "cat-b",
            "Beta",
            "beta",
            &[0.0, 1.0, 0.0],
            "bge-m3",
            3,
        )
        .expect("add cat-b");

        recalculate_owner(
            &conn,
            SemanticKind::Category,
            "cat-a",
            Some(vec![sample("Alpha", vec![1.0, 0.0])]),
        )
        .expect("recalculate with new dimensions");

        assert_eq!(
            existing_vec_dimension(&conn, SemanticKind::Category.vec_table()).expect("inspect dim"),
            Some(2)
        );
        let centroid = centroid_for(&conn, SemanticKind::Category, "cat-a");
        assert_eq!(centroid.len(), 2);
        assert_eq!(vector_count(&conn, SemanticKind::Category), 1);

        recalculate_owner(
            &conn,
            SemanticKind::Category,
            "cat-b",
            Some(vec![sample("Beta", vec![0.0, 1.0])]),
        )
        .expect("recalculate cat-b");
        let results =
            search_similar_owners(&conn, SemanticKind::Category, &[vec![0.0, 1.0]], Some(10))
                .expect("search after dimension change");
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].0, "cat-b");
        assert_eq!(vector_count(&conn, SemanticKind::Category), 2);
    }
}
