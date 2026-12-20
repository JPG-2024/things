mod youtube;
pub use crate::youtube::{get_youtube_transcript_timed, get_youtube_transcript_timed_text};

mod browser;
pub use crate::browser::BrowserState;

mod browser_session;
pub use crate::browser_session::{web_login, web_session_status};

mod youtube_scrape;
pub use crate::youtube_scrape::{
    get_youtube_video_info, scrape_youtube_feed, scrape_youtube_profile, set_youtube_browser_path,
    youtube_browser_status,
};

mod article_scrape;
pub use crate::article_scrape::{extract_web_article, extract_web_links};

mod embed_server;
pub use crate::embed_server::youtube_embed_url;

mod logging;
pub use crate::logging::{set_log_level, set_module_log};

mod download_media;
pub use crate::download_media::download_and_save_image;

mod db_manager;
pub use crate::db_manager::{
    db_active_name, db_create, db_delete, db_export, db_import, db_list, db_media_dir, db_rename,
    db_switch,
};

mod url;
pub use crate::url::url_to_folder_name;

mod web_store;
pub use crate::web_store::{
    assign_categories_to_article, assign_categories_to_articles, assign_categories_to_profile,
    cancel_raw_search, delete_web_store_articles_by_urls, delete_web_store_category,
    delete_web_store_domain, delete_web_store_profile, fetch_remote_profile,
    filter_existing_article_urls, get_article_analysis, get_article_categories,
    get_profile_categories, get_profile_summary, get_web_store_article_by_url,
    get_web_store_domain, get_web_store_profile, list_articles_by_categories,
    list_articles_without_profile, list_categories_with_articles, list_web_store_articles,
    list_web_store_categories, list_web_store_domains, list_web_store_profiles, read_raw_content,
    read_raw_content_by_url, save_article_analysis, search_article_keywords, search_raw_content,
    set_profile_article_order, update_profile_summary, update_web_store_article_error,
    update_web_store_article_favorite, update_web_store_article_viewed,
    update_web_store_category_favorite, update_web_store_profile_favorite,
    upsert_web_store_article, upsert_web_store_category, upsert_web_store_domain,
    upsert_web_store_profile, write_raw_content,
};

mod semantic_store;
pub use crate::semantic_store::{
    add_category_embedding_sample, add_profile_embedding_sample,
    get_semantic_model_status, list_all_category_embedding_samples,
    list_all_profile_embedding_samples, list_category_embedding_samples,
    list_profile_embedding_samples, recalculate_category_embedding,
    recalculate_profile_embedding, remove_category_embedding_sample,
    remove_profile_embedding_sample, search_similar_categories, search_similar_profiles,
};

mod audio_capture;
pub use crate::audio_capture::{
    start_system_audio_recording, stop_system_audio_recording, AudioRecorderState,
};

mod phonon_tts;
pub use crate::phonon_tts::{
    tts_list_voices, tts_phonon_available, tts_phonon_unload, tts_synthesize,
    tts_validate_checkpoint, PhononState,
};

mod embedding_store;
mod track_download;
pub use crate::embedding_store::{
    delete_article_embeddings, delete_chunk, delete_chunks_by_article, index_chunks,
    search_similar_chunks,
};
pub use crate::track_download::download_track;
mod global_shortcut;
use std::collections::HashMap;
use tauri::Manager;
use tauri::RunEvent;
use tauri_plugin_clipboard_manager::ClipboardExt;

#[tauri::command]
async fn read_clipboard_text(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.clipboard()
            .read_text()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Whether this build can register OS-global shortcuts at all.
#[tauri::command]
fn global_shortcut_supported() -> bool {
    cfg!(target_os = "linux")
}

/// Both shortcuts share one portal session, so the first probe/register owns
/// the binding and the activation listener; later calls read the cached keys.
async fn ensure_shortcuts(
    app: tauri::AppHandle,
    mode: global_shortcut::GlobalShortcutMode,
) -> Result<HashMap<String, String>, String> {
    if !global_shortcut_supported() {
        return Ok(HashMap::new());
    }

    let state = app.state::<global_shortcut::GlobalShortcutState>();
    if state.is_registered() {
        return Ok(state.all_triggers());
    }

    let triggers = global_shortcut::request(app.clone(), mode)
        .await
        .map_err(|error| error.to_string())?;
    if !triggers.is_empty() {
        state.mark_registered(triggers.clone());
    }

    Ok(triggers)
}

/// Reports the trigger the clipboard shortcut is bound to, without ever asking
/// the user to bind it. Starts the activation listeners when they are bound.
#[tauri::command]
async fn probe_global_shortcut(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(
        ensure_shortcuts(app, global_shortcut::GlobalShortcutMode::Probe)
            .await?
            .get(global_shortcut::CLIPBOARD_SHORTCUT_ID)
            .cloned(),
    )
}

/// Binds the shortcuts, opening the desktop confirmation dialog when the keys
/// have not been accepted before. Returns the bound clipboard trigger.
#[tauri::command]
async fn register_global_shortcut(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(
        ensure_shortcuts(app, global_shortcut::GlobalShortcutMode::Bind)
            .await?
            .get(global_shortcut::CLIPBOARD_SHORTCUT_ID)
            .cloned(),
    )
}

/// Probe/bind surface for the one-shot capture shortcut. It shares the same
/// portal session as the clipboard one.
#[tauri::command]
async fn probe_capture_only_shortcut(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(
        ensure_shortcuts(app, global_shortcut::GlobalShortcutMode::Probe)
            .await?
            .get(global_shortcut::CAPTURE_ONLY_SHORTCUT_ID)
            .cloned(),
    )
}

#[tauri::command]
async fn register_capture_only_shortcut(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(
        ensure_shortcuts(app, global_shortcut::GlobalShortcutMode::Bind)
            .await?
            .get(global_shortcut::CAPTURE_ONLY_SHORTCUT_ID)
            .cloned(),
    )
}

/// Brings the main window forward when the capture hotkey fires from another
/// app, for users who want to see the card appear.
#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    window.show().map_err(|error| error.to_string())?;
    if window.is_minimized().unwrap_or(false) {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    window.set_focus().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    dotenv::dotenv().ok();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .manage(AudioRecorderState::default())
        .manage(PhononState::default())
        .manage(global_shortcut::GlobalShortcutState::default())
        .manage(BrowserState::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Attach the logger first so the rest of startup is captured.
            // Never fatal: without it the app still runs, just without the
            // durable log channel.
            if let Err(error) = logging::init(app.handle()) {
                eprintln!("logging init failed: {error}");
            }
            db_manager::migrate_legacy_layout(app.handle())?;
            // App-wide Chromium profile: a signed-in session for the scrapers.
            // Non-fatal: scraping still works logged out; only authenticated
            // destinations degrade.
            let browser_state = app.state::<BrowserState>();
            if let Err(error) = db_manager::browser_profile_dir(app.handle())
                .and_then(|dir| browser_state.set_profile_dir(Some(dir.display().to_string())))
            {
                log::error!(target: "ui", "browser profile dir failed: {error}");
            }
            // Serves the YouTube player wrapper for the floating player; the
            // webview origin is a custom protocol in prod, which YouTube's
            // embed refuses (see embed_server.rs). Must not fail startup:
            // the only consumer degrades to "no iframe rendered".
            if let Err(error) = embed_server::start_embed_server() {
                log::error!(target: "ui", "youtube embed server failed to start: {error}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_web_store_articles,
            list_web_store_domains,
            get_web_store_domain,
            list_web_store_profiles,
            get_web_store_profile,
            list_articles_without_profile,
            list_articles_by_categories,
            list_categories_with_articles,
            get_web_store_article_by_url,
            filter_existing_article_urls,
            set_profile_article_order,
            upsert_web_store_article,
            upsert_web_store_domain,
            upsert_web_store_profile,
            fetch_remote_profile,
            delete_web_store_articles_by_urls,
            update_web_store_article_viewed,
            update_web_store_article_favorite,
            update_web_store_profile_favorite,
            update_web_store_category_favorite,
            update_profile_summary,
            update_web_store_article_error,
            delete_web_store_domain,
            delete_web_store_profile,
            get_article_analysis,
            save_article_analysis,
            get_article_categories,
            get_profile_categories,
            get_profile_summary,
            write_raw_content,
            read_raw_content,
            read_raw_content_by_url,
            search_raw_content,
            cancel_raw_search,
            search_article_keywords,
            list_web_store_categories,
            upsert_web_store_category,
            delete_web_store_category,
            assign_categories_to_article,
            assign_categories_to_articles,
            assign_categories_to_profile,
            list_category_embedding_samples,
            list_all_category_embedding_samples,
            list_profile_embedding_samples,
            list_all_profile_embedding_samples,
            add_category_embedding_sample,
            add_profile_embedding_sample,
            remove_category_embedding_sample,
            remove_profile_embedding_sample,
            recalculate_category_embedding,
            recalculate_profile_embedding,
            search_similar_categories,
            search_similar_profiles,
            get_semantic_model_status,
            get_youtube_transcript_timed,
            get_youtube_transcript_timed_text,
            scrape_youtube_profile,
            scrape_youtube_feed,
            get_youtube_video_info,
            youtube_browser_status,
            set_youtube_browser_path,
            web_login,
            web_session_status,
            extract_web_article,
            extract_web_links,
            youtube_embed_url,
            download_and_save_image,
            url_to_folder_name,
            read_clipboard_text,
            global_shortcut_supported,
            probe_global_shortcut,
            register_global_shortcut,
            probe_capture_only_shortcut,
            register_capture_only_shortcut,
            focus_main_window,
            index_chunks,
            search_similar_chunks,
            delete_chunks_by_article,
            delete_article_embeddings,
            delete_chunk,
            download_track,
            start_system_audio_recording,
            stop_system_audio_recording,
            tts_phonon_available,
            tts_validate_checkpoint,
            tts_list_voices,
            tts_synthesize,
            tts_phonon_unload,
            db_list,
            db_active_name,
            db_media_dir,
            db_create,
            db_switch,
            db_rename,
            db_delete,
            db_export,
            db_import,
            set_log_level,
            set_module_log,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    let _app_handle = app.handle().clone();

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            // The scrape browser is a child of this process: release it
            // explicitly so quitting never leaves an orphaned Chromium.
            let scrape_state = app_handle.state::<BrowserState>();
            scrape_state.close_browser();
        }
    });
}
