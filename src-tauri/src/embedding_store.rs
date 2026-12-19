use std::sync::Arc;

use arrow::array::builder::{ListBuilder, StringBuilder};
use arrow::array::{
    Array, FixedSizeListArray, Float32Array, Float64Array, Int32Array, Int64Array, ListArray,
    RecordBatch, StringArray,
};
use arrow::datatypes::{DataType, Field, Float32Type, Schema};
use futures::StreamExt;
use lancedb::connect;
use lancedb::index::Index;
use lancedb::query::{ExecutableQuery, QueryBase};
use lancedb::DistanceType;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::AppHandle;

use crate::web_store::read_raw_content_by_url;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkInput {
    pub article_url: String,
    pub chunk_text: Option<String>,
    pub embedding: Vec<f32>,
    pub created_at: Option<i64>,
    pub category: Option<Vec<String>>,
    pub profile_id: Option<String>,
    pub model_name: Option<String>,
    pub model_dimensions: Option<i32>,
    pub start_offset: Option<i32>,
    pub end_offset: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchChunkResult {
    pub id: String,
    pub article_url: String,
    pub chunk_text: String,
    pub distance: f64,
    pub category: Option<Vec<String>>,
    pub profile_id: Option<String>,
    pub model_name: Option<String>,
    pub model_dimensions: Option<i32>,
    pub start_offset: Option<i32>,
    pub end_offset: Option<i32>,
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

fn embeddings_path(app: &AppHandle) -> Result<String, String> {
    Ok(crate::db_manager::embeddings_dir(app)?
        .to_string_lossy()
        .to_string())
}

fn chunk_schema(dim: i32) -> Arc<Schema> {
    Arc::new(Schema::new(vec![
        Field::new("id", DataType::Utf8, false),
        Field::new("article_url", DataType::Utf8, false),
        Field::new("chunk_text", DataType::Utf8, true),
        Field::new(
            "embedding",
            DataType::FixedSizeList(Arc::new(Field::new("item", DataType::Float32, true)), dim),
            false,
        ),
        Field::new("created_at", DataType::Int64, false),
        Field::new(
            "category",
            DataType::List(Arc::new(Field::new("item", DataType::Utf8, true))),
            true,
        ),
        Field::new("profile_id", DataType::Utf8, true),
        Field::new("model_name", DataType::Utf8, true),
        Field::new("model_dimensions", DataType::Int32, true),
        Field::new("start_offset", DataType::Int32, true),
        Field::new("end_offset", DataType::Int32, true),
    ]))
}

fn build_batch(
    chunks: &[ChunkInput],
    schema: &Arc<Schema>,
    dim: i32,
) -> Result<RecordBatch, String> {
    let count = chunks.len();
    let mut ids: Vec<String> = Vec::with_capacity(count);
    let mut urls: Vec<String> = Vec::with_capacity(count);
    let mut texts: Vec<Option<String>> = Vec::with_capacity(count);
    let mut embeddings: Vec<Option<Vec<Option<f32>>>> = Vec::with_capacity(count);
    let mut created_ats: Vec<i64> = Vec::with_capacity(count);
    let mut category_builder = ListBuilder::new(StringBuilder::new());
    let mut profile_ids: Vec<Option<&str>> = Vec::with_capacity(count);
    let mut model_names: Vec<Option<&str>> = Vec::with_capacity(count);
    let mut model_dimensions_values: Vec<Option<i32>> = Vec::with_capacity(count);
    let mut start_offsets: Vec<Option<i32>> = Vec::with_capacity(count);
    let mut end_offsets: Vec<Option<i32>> = Vec::with_capacity(count);

    let now = now_millis();

    for chunk in chunks {
        ids.push(uuid::Uuid::new_v4().to_string());
        urls.push(chunk.article_url.clone());
        texts.push(chunk.chunk_text.clone());
        embeddings.push(Some(chunk.embedding.iter().map(|&v| Some(v)).collect()));
        created_ats.push(chunk.created_at.unwrap_or(now));
        match &chunk.category {
            Some(cats) => {
                for cat in cats {
                    category_builder.values().append_value(cat);
                }
                category_builder.append(true);
            }
            None => category_builder.append(false),
        }
        profile_ids.push(chunk.profile_id.as_deref());
        model_names.push(chunk.model_name.as_deref());
        model_dimensions_values.push(chunk.model_dimensions);
        start_offsets.push(chunk.start_offset);
        end_offsets.push(chunk.end_offset);
    }

    let id_array = Arc::new(StringArray::from(ids));
    let url_array = Arc::new(StringArray::from(urls));
    let text_array = Arc::new(StringArray::from(texts));
    let embedding_array =
        Arc::new(FixedSizeListArray::from_iter_primitive::<Float32Type, _, _>(embeddings, dim));
    let created_at_array = Arc::new(Int64Array::from(created_ats));
    let category_array = Arc::new(category_builder.finish());
    let profile_id_array = Arc::new(StringArray::from(profile_ids));
    let model_name_array = Arc::new(StringArray::from(model_names));
    let model_dimensions_array = Arc::new(Int32Array::from(model_dimensions_values));
    let start_offset_array = Arc::new(Int32Array::from(start_offsets));
    let end_offset_array = Arc::new(Int32Array::from(end_offsets));

    RecordBatch::try_new(
        schema.clone(),
        vec![
            id_array,
            url_array,
            text_array,
            embedding_array,
            created_at_array,
            category_array,
            profile_id_array,
            model_name_array,
            model_dimensions_array,
            start_offset_array,
            end_offset_array,
        ],
    )
    .map_err(|e: arrow::error::ArrowError| e.to_string())
}

fn escape_sql_ident(value: &str) -> String {
    value.replace('\'', "''")
}

#[tauri::command]
pub async fn index_chunks(
    app: AppHandle,
    table: String,
    chunks: Vec<ChunkInput>,
) -> Result<usize, String> {
    if chunks.is_empty() {
        return Ok(0);
    }

    let dim = chunks[0].embedding.len() as i32;
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let schema = chunk_schema(dim);
    let batch = build_batch(&chunks, &schema, dim)?;

    match db.open_table(&table).execute().await {
        Ok(tbl) => {
            // The `category` column changed from `Utf8` to `List<Utf8>`: a table
            // created with the old shape cannot accept the new batch, so it is
            // recreated. Embedding tables are derived data and are rebuilt on
            // the next index anyway.
            let needs_recreate = match tbl.schema().await {
                Ok(schema) => schema
                    .column_with_name("category")
                    .map(|(_, field)| !matches!(field.data_type(), DataType::List(_)))
                    .unwrap_or(true),
                Err(_) => true,
            };

            if needs_recreate {
                db.drop_table(&table, &[])
                    .await
                    .map_err(|e: lancedb::Error| e.to_string())?;
                let tbl = db
                    .create_table(&table, vec![batch])
                    .execute()
                    .await
                    .map_err(|e: lancedb::Error| e.to_string())?;
                let _ = tbl
                    .create_index(&["embedding"], Index::Auto)
                    .execute()
                    .await;
            } else {
                let article_url = &chunks[0].article_url;
                let predicate = format!("article_url = '{}'", escape_sql_ident(article_url));
                tbl.delete(&predicate)
                    .await
                    .map_err(|e: lancedb::Error| e.to_string())?;
                tbl.add(vec![batch])
                    .execute()
                    .await
                    .map_err(|e: lancedb::Error| e.to_string())?;
            }
        }
        Err(_) => {
            let tbl = db
                .create_table(&table, vec![batch])
                .execute()
                .await
                .map_err(|e: lancedb::Error| e.to_string())?;
            let _ = tbl
                .create_index(&["embedding"], Index::Auto)
                .execute()
                .await;
        }
    }

    Ok(chunks.len())
}

fn build_filter_pair(column: &str, value: &str) -> String {
    format!("{} = '{}'", column, value.replace('\'', "''"))
}

fn build_filter_pair_int(column: &str, value: i32) -> String {
    format!("{} = {}", column, value)
}

/// SQL predicate matching rows whose `List<Utf8>` column contains any of the
/// given values.
fn build_array_contains_any_filter(column: &str, values: &[String]) -> String {
    let predicates: Vec<String> = values
        .iter()
        .map(|value| format!("array_contains({}, '{}')", column, escape_sql_ident(value)))
        .collect();

    match predicates.len() {
        0 => "false".to_string(),
        1 => predicates.into_iter().next().unwrap_or_default(),
        _ => format!("({})", predicates.join(" OR ")),
    }
}

/// Extract a substring from raw content using char-based (Unicode scalar) offsets.
/// Returns None when offsets are missing or invalid so the caller can fall back.
fn extract_chunk_text(content: &str, start: Option<i32>, end: Option<i32>) -> Option<String> {
    let (s, e) = match (start, end) {
        (Some(s), Some(e)) if e > s => (s as usize, e as usize),
        _ => return None,
    };
    let chars: Vec<char> = content.chars().collect();
    let s = s.min(chars.len());
    let e = e.min(chars.len());
    if e <= s {
        return None;
    }
    Some(chars[s..e].iter().collect())
}

#[tauri::command]
pub async fn search_similar_chunks(
    app: AppHandle,
    table: String,
    embedding: Vec<f32>,
    limit: Option<usize>,
    article_url: Option<String>,
    category: Option<Vec<String>>,
    profile_id: Option<String>,
    model_name: Option<String>,
    model_dimensions: Option<i32>,
) -> Result<Vec<SearchChunkResult>, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;
    let tbl = db
        .open_table(&table)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let mut filters: Vec<String> = Vec::new();

    if let Some(ref url) = article_url {
        filters.push(build_filter_pair("article_url", url));
    }
    if let Some(ref cats) = category {
        if !cats.is_empty() {
            filters.push(build_array_contains_any_filter("category", cats));
        }
    }
    if let Some(ref pid) = profile_id {
        filters.push(build_filter_pair("profile_id", pid));
    }
    if let Some(ref mn) = model_name {
        filters.push(build_filter_pair("model_name", mn));
    }
    if let Some(md) = model_dimensions {
        filters.push(build_filter_pair_int("model_dimensions", md));
    }

    let mut query = tbl.query();

    if !filters.is_empty() {
        query = query.only_if(filters.join(" AND "));
    }

    let mut stream = query
        .nearest_to(embedding)
        .map_err(|e: lancedb::Error| e.to_string())?
        .limit(limit.unwrap_or(10))
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let mut batches: Vec<RecordBatch> = Vec::new();
    while let Some(batch_result) = stream.next().await {
        batches.push(batch_result.map_err(|e: lancedb::Error| e.to_string())?);
    }

    let mut raw_cache: HashMap<String, Option<String>> = HashMap::new();

    let mut results = Vec::new();
    for batch in &batches {
        let batch: &RecordBatch = batch;
        let ids: &StringArray = batch
            .column(0)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 0 is not StringArray")?;
        let urls: &StringArray = batch
            .column(1)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 1 is not StringArray")?;
        let texts: &StringArray = batch
            .column(2)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 2 is not StringArray")?;

        let categories: &ListArray = batch
            .column(5)
            .as_any()
            .downcast_ref::<ListArray>()
            .ok_or("column 5 is not ListArray")?;
        let profile_ids: &StringArray = batch
            .column(6)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 6 is not StringArray")?;
        let model_names: &StringArray = batch
            .column(7)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 7 is not StringArray")?;
        let model_dimensions_col: &Int32Array = batch
            .column(8)
            .as_any()
            .downcast_ref::<Int32Array>()
            .ok_or("column 8 is not Int32Array")?;
        let start_offset_col: &Int32Array = batch
            .column(9)
            .as_any()
            .downcast_ref::<Int32Array>()
            .ok_or("column 9 is not Int32Array")?;
        let end_offset_col: &Int32Array = batch
            .column(10)
            .as_any()
            .downcast_ref::<Int32Array>()
            .ok_or("column 10 is not Int32Array")?;

        let dist_col = batch
            .column_by_name("_distance")
            .ok_or("_distance column not found")?;
        let dist_values: Vec<f64> =
            if let Some(arr) = dist_col.as_any().downcast_ref::<Float32Array>() {
                (0..arr.len())
                    .map(|i| arr.value(i) as f64)
                    .collect::<Vec<f64>>()
            } else if let Some(arr) = dist_col.as_any().downcast_ref::<Float64Array>() {
                (0..arr.len()).map(|i| arr.value(i)).collect::<Vec<f64>>()
            } else {
                return Err("_distance column has unexpected type".to_string());
            };

        for i in 0..batch.num_rows() {
            let start_offset = if start_offset_col.is_null(i) {
                None
            } else {
                Some(start_offset_col.value(i))
            };
            let end_offset = if end_offset_col.is_null(i) {
                None
            } else {
                Some(end_offset_col.value(i))
            };

            let chunk_text = if texts.is_null(i) {
                let url = urls.value(i).to_string();
                let content = if let Some(cached) = raw_cache.get(&url) {
                    cached.clone()
                } else {
                    let loaded = read_raw_content_by_url(app.clone(), url.clone()).await;
                    raw_cache.insert(url.clone(), loaded.clone());
                    loaded
                };
                content
                    .as_ref()
                    .and_then(|c| extract_chunk_text(c, start_offset, end_offset))
                    .unwrap_or_default()
            } else {
                texts.value(i).to_string()
            };

            results.push(SearchChunkResult {
                id: ids.value(i).to_string(),
                article_url: urls.value(i).to_string(),
                chunk_text,
                distance: dist_values[i],
                category: if categories.is_null(i) {
                    None
                } else {
                    let values = categories.value(i);
                    values
                        .as_any()
                        .downcast_ref::<StringArray>()
                        .map(|strings| {
                            strings
                                .iter()
                                .flatten()
                                .map(|value| value.to_string())
                                .collect()
                        })
                },
                profile_id: if profile_ids.is_null(i) {
                    None
                } else {
                    Some(profile_ids.value(i).to_string())
                },
                model_name: if model_names.is_null(i) {
                    None
                } else {
                    Some(model_names.value(i).to_string())
                },
                model_dimensions: if model_dimensions_col.is_null(i) {
                    None
                } else {
                    Some(model_dimensions_col.value(i))
                },
                start_offset,
                end_offset,
            });
        }
    }

    Ok(results)
}

#[tauri::command]
pub async fn delete_chunks_by_article(
    app: AppHandle,
    table: String,
    article_url: String,
) -> Result<bool, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;
    let tbl = db
        .open_table(&table)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let predicate = format!("article_url = '{}'", escape_sql_ident(&article_url));
    tbl.delete(&predicate)
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    Ok(true)
}

#[tauri::command]
pub async fn delete_article_embeddings(
    app: AppHandle,
    article_url: String,
) -> Result<bool, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let tables: Vec<String> = db
        .table_names()
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let predicate = format!("article_url = '{}'", escape_sql_ident(&article_url));
    for table in tables {
        if let Ok(tbl) = db.open_table(&table).execute().await {
            let _ = tbl.delete(&predicate).await;
        }
    }
    Ok(true)
}

/// Deletes every embedding row of the given article urls across all tables in
/// one LanceDB session (one connection, one predicate per table). Table-level
/// failures are swallowed, mirroring `delete_article_embeddings`.
pub async fn delete_article_embeddings_batch(
    app: &AppHandle,
    urls: &[String],
) -> Result<bool, String> {
    if urls.is_empty() {
        return Ok(true);
    }

    let path = embeddings_path(app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let tables: Vec<String> = db
        .table_names()
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let escaped_urls: Vec<String> = urls.iter().map(|url| escape_sql_ident(url)).collect();
    let predicate = format!("article_url IN ({})", escaped_urls.join(", "));
    for table in tables {
        if let Ok(tbl) = db.open_table(&table).execute().await {
            let _ = tbl.delete(&predicate).await;
        }
    }
    Ok(true)
}

#[tauri::command]
pub async fn delete_chunk(app: AppHandle, table: String, id: String) -> Result<bool, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;
    let tbl = db
        .open_table(&table)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let predicate = format!("id = '{}'", escape_sql_ident(&id));
    tbl.delete(&predicate)
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    Ok(true)
}

// ── Category exemplars ────────────────────────────────────────────────
//
// One row per fed example: a `(category_id, article_url)` pair whose vector was
// derived from the article's `topics + keywords` text. The category index is a
// small, derived table keyed by exemplar id. It is rebuilt from SQLite
// (`category_exemplars`, the source of truth) whenever needed and searched with
// cosine distance so the caller can expose a similarity score in the 0..1 range
// and aggregate the best match per category.

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryExemplarEmbeddingInput {
    pub id: String,
    pub category_id: String,
    pub article_url: String,
    pub embedding: Vec<f32>,
    pub created_at: Option<i64>,
    pub model_name: Option<String>,
    pub model_dimensions: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryExemplarSearchResult {
    pub id: String,
    pub category_id: String,
    pub article_url: String,
    pub distance: f64,
    pub model_name: Option<String>,
    pub model_dimensions: Option<i32>,
}

fn category_exemplar_schema(dim: i32) -> Arc<Schema> {
    Arc::new(Schema::new(vec![
        Field::new("id", DataType::Utf8, false),
        Field::new("category_id", DataType::Utf8, false),
        Field::new("article_url", DataType::Utf8, false),
        Field::new(
            "embedding",
            DataType::FixedSizeList(Arc::new(Field::new("item", DataType::Float32, true)), dim),
            false,
        ),
        Field::new("created_at", DataType::Int64, false),
        Field::new("model_name", DataType::Utf8, true),
        Field::new("model_dimensions", DataType::Int32, true),
    ]))
}

fn build_category_exemplar_batch(
    items: &[CategoryExemplarEmbeddingInput],
    schema: &Arc<Schema>,
    dim: i32,
) -> Result<RecordBatch, String> {
    let count = items.len();
    let mut ids: Vec<String> = Vec::with_capacity(count);
    let mut category_ids: Vec<String> = Vec::with_capacity(count);
    let mut urls: Vec<String> = Vec::with_capacity(count);
    let mut embeddings: Vec<Option<Vec<Option<f32>>>> = Vec::with_capacity(count);
    let mut created_ats: Vec<i64> = Vec::with_capacity(count);
    let mut model_names: Vec<Option<&str>> = Vec::with_capacity(count);
    let mut model_dimensions_values: Vec<Option<i32>> = Vec::with_capacity(count);

    let now = now_millis();

    for item in items {
        ids.push(item.id.clone());
        category_ids.push(item.category_id.clone());
        urls.push(item.article_url.clone());
        embeddings.push(Some(item.embedding.iter().map(|&v| Some(v)).collect()));
        created_ats.push(item.created_at.unwrap_or(now));
        model_names.push(item.model_name.as_deref());
        model_dimensions_values.push(item.model_dimensions);
    }

    RecordBatch::try_new(
        schema.clone(),
        vec![
            Arc::new(StringArray::from(ids)),
            Arc::new(StringArray::from(category_ids)),
            Arc::new(StringArray::from(urls)),
            Arc::new(FixedSizeListArray::from_iter_primitive::<Float32Type, _, _>(embeddings, dim)),
            Arc::new(Int64Array::from(created_ats)),
            Arc::new(StringArray::from(model_names)),
            Arc::new(Int32Array::from(model_dimensions_values)),
        ],
    )
    .map_err(|e: arrow::error::ArrowError| e.to_string())
}

/// Insert or replace exemplar vectors, keyed by exemplar id.
///
/// Creates the table on first write and deletes any existing row for each id
/// before adding, so re-embedding an exemplar never duplicates it.
#[tauri::command]
pub async fn upsert_category_exemplar_embeddings(
    app: AppHandle,
    table: String,
    items: Vec<CategoryExemplarEmbeddingInput>,
) -> Result<usize, String> {
    if items.is_empty() {
        return Ok(0);
    }

    let dim = items[0].embedding.len() as i32;
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let schema = category_exemplar_schema(dim);
    let batch = build_category_exemplar_batch(&items, &schema, dim)?;

    match db.open_table(&table).execute().await {
        Ok(tbl) => {
            for item in &items {
                let predicate = format!("id = '{}'", escape_sql_ident(&item.id));
                tbl.delete(&predicate)
                    .await
                    .map_err(|e: lancedb::Error| e.to_string())?;
            }
            tbl.add(vec![batch])
                .execute()
                .await
                .map_err(|e: lancedb::Error| e.to_string())?;
        }
        Err(_) => {
            let tbl = db
                .create_table(&table, vec![batch])
                .execute()
                .await
                .map_err(|e: lancedb::Error| e.to_string())?;
            let _ = tbl
                .create_index(&["embedding"], Index::Auto)
                .execute()
                .await;
        }
    }

    Ok(items.len())
}

/// Drop and recreate the exemplar table from the provided items.
///
/// Used when the derived index is missing, corrupted, or built with a
/// different embedding model/dimension.
#[tauri::command]
pub async fn rebuild_category_exemplar_embeddings(
    app: AppHandle,
    table: String,
    items: Vec<CategoryExemplarEmbeddingInput>,
) -> Result<usize, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let _ = db.drop_table(&table, &[]).await;

    if items.is_empty() {
        return Ok(0);
    }

    let dim = items[0].embedding.len() as i32;
    let schema = category_exemplar_schema(dim);
    let batch = build_category_exemplar_batch(&items, &schema, dim)?;

    let tbl = db
        .create_table(&table, vec![batch])
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;
    let _ = tbl
        .create_index(&["embedding"], Index::Auto)
        .execute()
        .await;

    Ok(items.len())
}

/// Search the exemplar index with cosine distance.
///
/// `distance` is cosine distance (`1 - cosine similarity`), so the caller can
/// expose `1 - distance` as a 0..1 similarity score and keep the best match per
/// category.
#[tauri::command]
pub async fn search_similar_category_exemplars(
    app: AppHandle,
    table: String,
    embedding: Vec<f32>,
    limit: Option<usize>,
) -> Result<Vec<CategoryExemplarSearchResult>, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;
    let tbl = db
        .open_table(&table)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let mut stream = tbl
        .query()
        .nearest_to(embedding)
        .map_err(|e: lancedb::Error| e.to_string())?
        .distance_type(DistanceType::Cosine)
        .limit(limit.unwrap_or(10))
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let mut batches: Vec<RecordBatch> = Vec::new();
    while let Some(batch_result) = stream.next().await {
        batches.push(batch_result.map_err(|e: lancedb::Error| e.to_string())?);
    }

    let mut results = Vec::new();
    for batch in &batches {
        let batch: &RecordBatch = batch;
        let ids: &StringArray = batch
            .column(0)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 0 is not StringArray")?;
        let category_ids: &StringArray = batch
            .column(1)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 1 is not StringArray")?;
        let urls: &StringArray = batch
            .column(2)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 2 is not StringArray")?;
        let model_names: &StringArray = batch
            .column(5)
            .as_any()
            .downcast_ref::<StringArray>()
            .ok_or("column 5 is not StringArray")?;
        let model_dimensions_col: &Int32Array = batch
            .column(6)
            .as_any()
            .downcast_ref::<Int32Array>()
            .ok_or("column 6 is not Int32Array")?;

        let dist_col = batch
            .column_by_name("_distance")
            .ok_or("_distance column not found")?;
        let dist_values: Vec<f64> =
            if let Some(arr) = dist_col.as_any().downcast_ref::<Float32Array>() {
                (0..arr.len())
                    .map(|i| arr.value(i) as f64)
                    .collect::<Vec<f64>>()
            } else if let Some(arr) = dist_col.as_any().downcast_ref::<Float64Array>() {
                (0..arr.len()).map(|i| arr.value(i)).collect::<Vec<f64>>()
            } else {
                return Err("_distance column has unexpected type".to_string());
            };

        for i in 0..batch.num_rows() {
            results.push(CategoryExemplarSearchResult {
                id: ids.value(i).to_string(),
                category_id: category_ids.value(i).to_string(),
                article_url: urls.value(i).to_string(),
                distance: dist_values[i],
                model_name: if model_names.is_null(i) {
                    None
                } else {
                    Some(model_names.value(i).to_string())
                },
                model_dimensions: if model_dimensions_col.is_null(i) {
                    None
                } else {
                    Some(model_dimensions_col.value(i))
                },
            });
        }
    }

    Ok(results)
}

/// Hard-delete a single exemplar vector by id.
///
/// Missing table is treated as success (nothing to delete).
#[tauri::command]
pub async fn delete_category_exemplar_embedding(
    app: AppHandle,
    table: String,
    id: String,
) -> Result<bool, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let tbl = match db.open_table(&table).execute().await {
        Ok(tbl) => tbl,
        Err(_) => return Ok(true),
    };

    let predicate = format!("id = '{}'", escape_sql_ident(&id));
    tbl.delete(&predicate)
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    Ok(true)
}

/// Hard-delete every exemplar vector that belongs to a category.
///
/// Used when a category is removed: the SQLite rows are deleted by the store,
/// this clears the derived vectors.
#[tauri::command]
pub async fn delete_category_exemplar_embeddings_by_category(
    app: AppHandle,
    table: String,
    category_id: String,
) -> Result<bool, String> {
    let path = embeddings_path(&app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let tbl = match db.open_table(&table).execute().await {
        Ok(tbl) => tbl,
        Err(_) => return Ok(true),
    };

    let predicate = format!("category_id = '{}'", escape_sql_ident(&category_id));
    tbl.delete(&predicate)
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    Ok(true)
}

/// Hard-deletes the exemplar vectors whose source article url is in `urls`.
///
/// Missing table is treated as success (nothing to delete).
pub async fn delete_category_exemplar_embeddings_by_article_urls(
    app: &AppHandle,
    table: &str,
    urls: &[String],
) -> Result<bool, String> {
    if urls.is_empty() {
        return Ok(true);
    }

    let path = embeddings_path(app)?;
    let db = connect(&path)
        .execute()
        .await
        .map_err(|e: lancedb::Error| e.to_string())?;

    let tbl = match db.open_table(table).execute().await {
        Ok(tbl) => tbl,
        Err(_) => return Ok(true),
    };

    let escaped_urls: Vec<String> = urls.iter().map(|url| escape_sql_ident(url)).collect();
    let predicate = format!("article_url IN ({})", escaped_urls.join(", "));
    let _ = tbl.delete(&predicate).await;

    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use arrow::array::{ListArray, StringArray};
    use std::fs;

    fn sample_chunks() -> Vec<ChunkInput> {
        vec![
            ChunkInput {
                article_url: "a".into(),
                chunk_text: Some("t1".into()),
                embedding: vec![0.1, 0.2, 0.3, 0.4],
                created_at: None,
                category: Some(vec!["music".into()]),
                profile_id: Some("p".into()),
                model_name: Some("m".into()),
                model_dimensions: Some(4),
                start_offset: Some(0),
                end_offset: Some(4),
            },
            ChunkInput {
                article_url: "b".into(),
                chunk_text: Some("t2".into()),
                embedding: vec![0.4, 0.3, 0.2, 0.1],
                created_at: None,
                category: Some(vec!["gaming".into(), "music".into()]),
                profile_id: Some("p".into()),
                model_name: Some("m".into()),
                model_dimensions: Some(4),
                start_offset: Some(0),
                end_offset: Some(4),
            },
            ChunkInput {
                article_url: "c".into(),
                chunk_text: Some("t3".into()),
                embedding: vec![0.5, 0.5, 0.5, 0.5],
                created_at: None,
                category: None,
                profile_id: None,
                model_name: None,
                model_dimensions: None,
                start_offset: None,
                end_offset: None,
            },
        ]
    }

    fn stored_categories(batch: &RecordBatch) -> Vec<Option<Vec<String>>> {
        let categories: &ListArray = batch
            .column_by_name("category")
            .expect("category column")
            .as_any()
            .downcast_ref::<ListArray>()
            .expect("category column is a ListArray");

        (0..batch.num_rows())
            .map(|i| {
                if categories.is_null(i) {
                    return None;
                }
                let values = categories.value(i);
                let strings = values
                    .as_any()
                    .downcast_ref::<StringArray>()
                    .expect("list values are strings");
                Some(
                    strings
                        .iter()
                        .flatten()
                        .map(|value| value.to_string())
                        .collect(),
                )
            })
            .collect()
    }

    #[tokio::test]
    async fn category_list_column_round_trips_and_filters() {
        let dir =
            std::env::temp_dir().join(format!("things-embeddings-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.to_string_lossy().to_string();

        let db = connect(&path).execute().await.expect("connect");
        let schema = chunk_schema(4);
        let batch = build_batch(&sample_chunks(), &schema, 4).expect("build batch");
        let tbl = db
            .create_table("chunks", vec![batch])
            .execute()
            .await
            .expect("create table");

        let mut stream = tbl.query().limit(10).execute().await.expect("query");
        let mut stored: Vec<Option<Vec<String>>> = Vec::new();
        while let Some(batch_result) = stream.next().await {
            let batch = batch_result.expect("batch");
            stored.extend(stored_categories(&batch));
        }
        assert_eq!(stored.len(), 3);
        assert_eq!(stored[0], Some(vec!["music".to_string()]));
        assert_eq!(
            stored[1],
            Some(vec!["gaming".to_string(), "music".to_string()])
        );
        assert_eq!(stored[2], None);

        // `array_contains_any` matches every row whose list holds the value.
        let filter = build_array_contains_any_filter("category", &["music".to_string()]);
        let mut stream = tbl
            .query()
            .only_if(filter)
            .limit(10)
            .execute()
            .await
            .expect("filtered query");
        let mut matched = 0usize;
        while let Some(batch_result) = stream.next().await {
            let batch = batch_result.expect("batch");
            matched += batch.num_rows();
        }
        assert_eq!(matched, 2);

        // Multiple values OR together: only `gaming` exists, so one row.
        let filter = build_array_contains_any_filter(
            "category",
            &["gaming".to_string(), "news".to_string()],
        );
        let mut stream = tbl
            .query()
            .only_if(filter)
            .limit(10)
            .execute()
            .await
            .expect("filtered query");
        let mut matched = 0usize;
        while let Some(batch_result) = stream.next().await {
            let batch = batch_result.expect("batch");
            matched += batch.num_rows();
        }
        assert_eq!(matched, 1);

        // A category nobody has matches nothing.
        let filter = build_array_contains_any_filter("category", &["news".to_string()]);
        let mut stream = tbl
            .query()
            .only_if(filter)
            .limit(10)
            .execute()
            .await
            .expect("filtered query");
        let mut matched = 0usize;
        while let Some(batch_result) = stream.next().await {
            let batch = batch_result.expect("batch");
            matched += batch.num_rows();
        }
        assert_eq!(matched, 0);

        let _ = fs::remove_dir_all(&dir);
    }
}
