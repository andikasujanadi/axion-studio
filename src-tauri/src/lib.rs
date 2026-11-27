pub mod commands;
pub mod exporter;
pub mod model;

use commands::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let config = tauri::utils::config::WindowEffectsConfig {
                    effects: vec![tauri::window::Effect::Mica, tauri::window::Effect::Acrylic],
                    state: None,
                    radius: None,
                    color: None,
                    interactive: false,
                };
                let _ = window.set_effects(Some(config));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_system_info,
            commands::undo,
            commands::redo,
            commands::pick_and_import_media,
            commands::import_media_from_path,
            commands::remove_media_asset,
            commands::update_media_metadata,
            commands::get_project,
            commands::add_clip,
            commands::duplicate_clip,
            commands::cut_clip,
            commands::trim_clip,
            commands::move_clip,
            commands::move_clips,
            commands::delete_clip,
            commands::delete_clips,
            commands::ripple_delete_clips,
            commands::delete_gap,
            commands::separate_audio,
            commands::set_clip_volume,
            commands::set_clip_enabled,
            commands::set_track_visibility,
            commands::set_track_mute,
            commands::set_track_volume,
            commands::add_track,
            commands::delete_track,
            commands::rename_track,
            commands::restore_clip_audio,
            commands::set_clip_assigned_audio_track,
            commands::save_project,
            commands::save_project_dialog,
            commands::open_project_dialog,
            commands::get_export_info,
            commands::pick_export_path,
            commands::check_file_exists,
            commands::start_export,
            commands::cancel_export,
            commands::reveal_in_explorer,
            commands::add_marker,
            commands::update_marker,
            commands::delete_marker,
            commands::clear_markers,
            commands::export_video_dialog,
            commands::new_project,
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close,
            commands::window_start_dragging,
            commands::set_window_effects,
            commands::is_window_maximized,
            commands::set_clip_transform,
            commands::add_or_update_keyframe,
            commands::clear_property_keyframes,
            commands::delete_keyframe,
            commands::add_adjustment_layer,
            commands::create_adjustment_layer_asset,
            commands::set_project_settings,
            commands::add_subtitle,
            commands::update_subtitle,
            commands::split_subtitle,
            commands::merge_subtitles,
            commands::delete_subtitle,
            commands::clear_subtitles,
            commands::set_subtitles,
            commands::update_subtitle_style,
            commands::import_srt_file,
            commands::export_subtitles_file,
            commands::extract_timeline_audio_for_transcription,
            commands::detect_speech_segments,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
