use crate::exporter::Exporter;
use crate::model::{Clip, MediaAsset, Project, SubtitleItem, SubtitleStyle, SubtitleWord, Track, TrackType};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

pub struct AppState {
    pub project: Mutex<Project>,
    pub undo_stack: Mutex<Vec<Project>>,
    pub redo_stack: Mutex<Vec<Project>>,
    pub current_project_path: Mutex<Option<String>>,
    pub export_cancel_flag: Mutex<Option<Arc<AtomicBool>>>,
    pub export_pid: Mutex<Option<u32>>,
    pub cached_system_info: Mutex<Option<SystemInfo>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            project: Mutex::new(Project::default()),
            undo_stack: Mutex::new(Vec::new()),
            redo_stack: Mutex::new(Vec::new()),
            current_project_path: Mutex::new(None),
            export_cancel_flag: Mutex::new(None),
            export_pid: Mutex::new(None),
            cached_system_info: Mutex::new(None),
        }
    }
}

fn push_undo(state: &State<'_, AppState>) {
    if let Ok(proj) = state.project.lock() {
        if let Ok(mut undo) = state.undo_stack.lock() {
            undo.push(proj.clone());
            if undo.len() > 50 {
                undo.remove(0);
            }
        }
        if let Ok(mut redo) = state.redo_stack.lock() {
            redo.clear();
        }
    }
}

#[tauri::command]
pub fn undo(state: State<'_, AppState>) -> Result<Project, String> {
    let mut undo = state.undo_stack.lock().map_err(|e| e.to_string())?;
    if let Some(prev) = undo.pop() {
        let mut current = state.project.lock().map_err(|e| e.to_string())?;
        let mut redo = state.redo_stack.lock().map_err(|e| e.to_string())?;
        redo.push(current.clone());
        *current = prev.clone();
        Ok(prev)
    } else {
        let current = state.project.lock().map_err(|e| e.to_string())?;
        Ok(current.clone())
    }
}

#[tauri::command]
pub fn redo(state: State<'_, AppState>) -> Result<Project, String> {
    let mut redo = state.redo_stack.lock().map_err(|e| e.to_string())?;
    if let Some(next) = redo.pop() {
        let mut current = state.project.lock().map_err(|e| e.to_string())?;
        let mut undo = state.undo_stack.lock().map_err(|e| e.to_string())?;
        undo.push(current.clone());
        *current = next.clone();
        Ok(next)
    } else {
        let current = state.project.lock().map_err(|e| e.to_string())?;
        Ok(current.clone())
    }
}

#[tauri::command]
pub fn pick_and_import_media(
    state: State<'_, AppState>,
) -> Result<Vec<MediaAsset>, String> {
    let files = rfd::FileDialog::new()
        .add_filter(
            "Media Files",
            &[
                "mp4", "mkv", "mov", "webm", "avi", "wmv", "flv", "mp3", "wav", "aac", "ogg",
                "flac", "m4a", "png", "jpg", "jpeg", "webp", "bmp", "gif",
            ],
        )
        .set_title("Import Media (Reference-Only)")
        .pick_files();

    let mut imported = Vec::new();
    if let Some(paths) = files {
        push_undo(&state);
        let mut proj = state.project.lock().map_err(|e| e.to_string())?;
        for p in paths {
            let path_str = p.to_string_lossy().to_string();
            match proj.add_media_asset(&path_str) {
                Ok(asset) => imported.push(asset),
                Err(err) => eprintln!("Error importing {}: {}", path_str, err),
            }
        }
    }

    Ok(imported)
}

#[tauri::command]
pub fn import_media_from_path(
    state: State<'_, AppState>,
    path: String,
) -> Result<MediaAsset, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.add_media_asset(&path)
}

#[tauri::command]
pub fn remove_media_asset(
    state: State<'_, AppState>,
    media_id: String,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.remove_media_asset(&media_id)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn update_media_metadata(
    state: State<'_, AppState>,
    media_id: String,
    duration: f64,
    width: Option<u32>,
    height: Option<u32>,
    has_audio: bool,
) -> Result<(), String> {
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.update_media_metadata(&media_id, duration, width, height, has_audio)
}

#[tauri::command]
pub fn get_project(state: State<'_, AppState>) -> Result<Project, String> {
    let proj = state.project.lock().map_err(|e| e.to_string())?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn add_clip(
    state: State<'_, AppState>,
    track_id: String,
    media_id: String,
    timeline_in: f64,
    duration: Option<f64>,
) -> Result<Clip, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.add_clip_to_track(&track_id, &media_id, timeline_in, duration)
}

#[tauri::command]
pub fn cut_clip(
    state: State<'_, AppState>,
    clip_id: String,
    split_time: f64,
) -> Result<(Clip, Clip), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.cut_clip(&clip_id, split_time)
}

#[tauri::command]
pub fn trim_clip(
    state: State<'_, AppState>,
    clip_id: String,
    timeline_in: f64,
    timeline_out: f64,
    source_in: f64,
    source_out: f64,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.trim_clip(&clip_id, timeline_in, timeline_out, source_in, source_out)
}

#[tauri::command]
pub fn move_clip(
    state: State<'_, AppState>,
    clip_id: String,
    target_track_id: String,
    timeline_in: f64,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.move_clip(&clip_id, &target_track_id, timeline_in)
}

#[derive(Deserialize)]
pub struct MoveClipItem {
    pub clip_id: String,
    pub target_track_id: String,
    pub timeline_in: f64,
}

#[tauri::command]
pub fn move_clips(
    state: State<'_, AppState>,
    items: Vec<MoveClipItem>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    for item in items {
        let _ = proj.move_clip(&item.clip_id, &item.target_track_id, item.timeline_in);
    }
    Ok(proj.clone())
}

#[tauri::command]
pub fn delete_clip(
    state: State<'_, AppState>,
    clip_id: String,
) -> Result<Clip, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.delete_clip(&clip_id)
}

#[tauri::command]
pub fn duplicate_clip(
    state: State<'_, AppState>,
    clip_id: String,
) -> Result<Clip, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.duplicate_clip(&clip_id)
}

#[tauri::command]
pub fn delete_clips(
    state: State<'_, AppState>,
    clip_ids: Vec<String>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    for id in clip_ids {
        let _ = proj.delete_clip(&id);
    }
    Ok(proj.clone())
}

#[tauri::command]
pub fn ripple_delete_clips(
    state: State<'_, AppState>,
    clip_ids: Vec<String>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.ripple_delete_clips(&clip_ids)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn delete_gap(
    state: State<'_, AppState>,
    track_id: Option<String>,
    gap_start: f64,
    gap_end: f64,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.delete_gap(track_id.as_deref(), gap_start, gap_end)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn separate_audio(
    state: State<'_, AppState>,
    clip_id: String,
) -> Result<Clip, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.separate_audio(&clip_id)
}

#[tauri::command]
pub fn set_clip_volume(
    state: State<'_, AppState>,
    clip_id: String,
    volume: f32,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_clip_volume(&clip_id, volume)
}

#[tauri::command]
pub fn set_clip_enabled(
    state: State<'_, AppState>,
    clip_id: String,
    enabled: bool,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_clip_enabled(&clip_id, enabled)
}

#[tauri::command]
pub fn set_track_visibility(
    state: State<'_, AppState>,
    track_id: String,
    visible: bool,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_track_visibility(&track_id, visible)
}

#[tauri::command]
pub fn set_track_mute(
    state: State<'_, AppState>,
    track_id: String,
    muted: bool,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_track_mute(&track_id, muted)
}

#[tauri::command]
pub fn set_track_volume(
    state: State<'_, AppState>,
    track_id: String,
    volume: f32,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_track_volume(&track_id, volume)
}

#[tauri::command]
pub fn add_track(
    state: State<'_, AppState>,
    track_type: String,
    name: Option<String>,
) -> Result<Track, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    let t_type = match track_type.to_lowercase().as_str() {
        "video" => TrackType::Video,
        "audio" => TrackType::Audio,
        _ => return Err("Invalid track type".to_string()),
    };
    Ok(proj.add_track(t_type, name))
}

#[tauri::command]
pub fn delete_track(
    state: State<'_, AppState>,
    track_id: String,
) -> Result<(), String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.delete_track(&track_id)
}

#[tauri::command]
pub fn rename_track(
    state: State<'_, AppState>,
    track_id: String,
    new_name: String,
) -> Result<Track, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.rename_track(&track_id, &new_name)
}

#[tauri::command]
pub fn restore_clip_audio(
    state: State<'_, AppState>,
    clip_id: String,
) -> Result<Clip, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.restore_clip_audio(&clip_id)
}

#[tauri::command]
pub fn set_clip_assigned_audio_track(
    state: State<'_, AppState>,
    clip_id: String,
    track_id: String,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_clip_assigned_audio_track(&clip_id, &track_id)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn save_project(state: State<'_, AppState>) -> Result<String, String> {
    let existing_path = {
        let p = state.current_project_path.lock().map_err(|e| e.to_string())?;
        p.clone()
    };

    if let Some(path) = existing_path {
        let proj = state.project.lock().map_err(|e| e.to_string())?;
        let json = serde_json::to_string_pretty(&*proj).map_err(|e| e.to_string())?;
        std::fs::write(&path, json).map_err(|e| e.to_string())?;
        Ok(path)
    } else {
        save_project_dialog(state)
    }
}

#[tauri::command]
pub fn save_project_dialog(state: State<'_, AppState>) -> Result<String, String> {
    let file = rfd::FileDialog::new()
        .add_filter("Project File", &["vproj", "json"])
        .set_file_name("project.vproj")
        .save_file();

    if let Some(path) = file {
        let path_str = path.to_string_lossy().to_string();
        let mut proj = state.project.lock().map_err(|e| e.to_string())?;
        if let Some(stem) = path.file_stem() {
            let file_stem_str = stem.to_string_lossy().to_string();
            if !file_stem_str.is_empty() {
                proj.name = file_stem_str;
            }
        }
        let json = serde_json::to_string_pretty(&*proj).map_err(|e| e.to_string())?;
        std::fs::write(&path, json).map_err(|e| e.to_string())?;
        if let Ok(mut current_path) = state.current_project_path.lock() {
            *current_path = Some(path_str.clone());
        }
        Ok(path_str)
    } else {
        Err("Save cancelled".to_string())
    }
}

#[tauri::command]
pub fn open_project_dialog(state: State<'_, AppState>) -> Result<Project, String> {
    let file = rfd::FileDialog::new()
        .add_filter("Project File", &["vproj", "json"])
        .pick_file();

    if let Some(path) = file {
        let path_str = path.to_string_lossy().to_string();
        let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let mut loaded: Project = serde_json::from_str(&content).map_err(|e| e.to_string())?;
        if let Some(stem) = path.file_stem() {
            let file_stem_str = stem.to_string_lossy().to_string();
            if !file_stem_str.is_empty() {
                loaded.name = file_stem_str;
            }
        }
        push_undo(&state);
        let mut proj = state.project.lock().map_err(|e| e.to_string())?;
        *proj = loaded.clone();
        if let Ok(mut current_path) = state.current_project_path.lock() {
            *current_path = Some(path_str);
        }
        Ok(loaded)
    } else {
        Err("Open cancelled".to_string())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ExportInfo {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub total_duration: f64,
    pub video_clip_count: usize,
    pub audio_clip_count: usize,
    pub default_output_path: String,
}

#[tauri::command]
pub fn get_export_info(state: State<'_, AppState>) -> Result<ExportInfo, String> {
    let proj = state.project.lock().map_err(|e| e.to_string())?;
    let duration = Exporter::get_timeline_duration(&*proj);
    let mut v_count = 0;
    for t in &proj.timeline.video_tracks {
        if t.visible {
            for c in &t.clips {
                if c.enabled {
                    v_count += 1;
                }
            }
        }
    }
    let mut a_count = 0;
    for t in &proj.timeline.audio_tracks {
        if !t.muted {
            for c in &t.clips {
                if c.enabled {
                    a_count += 1;
                }
            }
        }
    }

    let default_name = format!("render_{}p.mp4", proj.height);
    let default_dir = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    let default_path = std::path::Path::new(&default_dir)
        .join("Videos")
        .join(&default_name)
        .to_string_lossy()
        .to_string();

    Ok(ExportInfo {
        width: proj.width,
        height: proj.height,
        fps: proj.fps,
        total_duration: duration,
        video_clip_count: v_count,
        audio_clip_count: a_count,
        default_output_path: default_path,
    })
}

#[tauri::command]
pub fn pick_export_path(default_filename: Option<String>) -> Result<Option<String>, String> {
    let name = default_filename.unwrap_or_else(|| "render.mp4".to_string());
    let file = rfd::FileDialog::new()
        .add_filter("MP4 Video", &["mp4"])
        .set_file_name(&name)
        .save_file();

    Ok(file.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn check_file_exists(path: String) -> bool {
    let p = std::path::Path::new(&path);
    p.exists()
}

#[tauri::command]
pub fn add_marker(
    state: State<'_, AppState>,
    time: f64,
    name: Option<String>,
    color: Option<String>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.add_marker(time, name, color);
    Ok(proj.clone())
}

#[tauri::command]
pub fn update_marker(
    state: State<'_, AppState>,
    id: String,
    time: Option<f64>,
    name: Option<String>,
    color: Option<String>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.update_marker(&id, time, name, color)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn delete_marker(state: State<'_, AppState>, id: String) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.delete_marker(&id);
    Ok(proj.clone())
}

#[tauri::command]
pub fn clear_markers(state: State<'_, AppState>) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.clear_markers();
    Ok(proj.clone())
}

#[tauri::command]
pub fn start_export(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    output_path: String,
    range_in: Option<f64>,
    range_out: Option<f64>,
) -> Result<(), String> {
    let proj = state.project.lock().map_err(|e| e.to_string())?.clone();
    let is_cancelled = Arc::new(AtomicBool::new(false));

    if let Ok(mut cancel_flag) = state.export_cancel_flag.lock() {
        *cancel_flag = Some(is_cancelled.clone());
    }

    let app_clone = app.clone();
    let state_app = app.clone();
    let out_clone = output_path.clone();

    std::thread::spawn(move || {
        let app_progress = app_clone.clone();
        let set_pid = {
            let state_app = state_app.clone();
            move |pid: u32| {
                if let Some(state) = state_app.try_state::<AppState>() {
                    if let Ok(mut p) = state.export_pid.lock() {
                        *p = Some(pid);
                    }
                }
            }
        };

        let result = Exporter::execute_export_streaming(
            &proj,
            &out_clone,
            range_in,
            range_out,
            move |progress| {
                let _ = app_progress.emit("render-progress", progress);
            },
            is_cancelled,
            set_pid,
        );

        // Clear export PID when finished
        if let Some(state) = state_app.try_state::<AppState>() {
            if let Ok(mut p) = state.export_pid.lock() {
                *p = None;
            }
            if let Ok(mut c) = state.export_cancel_flag.lock() {
                *c = None;
            }
        }

        if let Err(e) = result {
            eprintln!("Export background thread finished with error: {}", e);
        }
    });

    Ok(())
}

#[tauri::command]
pub fn cancel_export(state: State<'_, AppState>) -> Result<bool, String> {
    let mut cancelled = false;
    if let Ok(flag_opt) = state.export_cancel_flag.lock() {
        if let Some(flag) = flag_opt.as_ref() {
            flag.store(true, Ordering::SeqCst);
            cancelled = true;
        }
    }
    if let Ok(mut pid_opt) = state.export_pid.lock() {
        if let Some(pid) = pid_opt.take() {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let _ = std::process::Command::new("taskkill")
                    .args(["/F", "/T", "/PID", &pid.to_string()])
                    .creation_flags(0x08000000)
                    .output();
            }
            #[cfg(not(windows))]
            {
                let _ = std::process::Command::new("kill")
                    .args(["-9", &pid.to_string()])
                    .output();
            }
            cancelled = true;
        }
    }
    Ok(cancelled)
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", path))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(parent) = std::path::Path::new(&path).parent() {
            let _ = std::process::Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| format!("Failed to open file manager: {}", e))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn export_video_dialog(state: State<'_, AppState>) -> Result<String, String> {
    let file = rfd::FileDialog::new()
        .add_filter("MP4 Video", &["mp4"])
        .set_file_name("render.mp4")
        .save_file();

    if let Some(path) = file {
        let output_path = path.to_string_lossy().to_string();
        let proj = state.project.lock().map_err(|e| e.to_string())?;
        Exporter::execute_export(&*proj, &output_path)
    } else {
        Err("Export cancelled".to_string())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SystemInfo {
    pub app_name: String,
    pub app_version: String,
    pub os_name: String,
    pub os_version: String,
    pub architecture: String,
    pub computer_name: String,
    pub cpu_model: String,
    pub cpu_threads: usize,
    pub total_ram_mb: u64,
    pub free_ram_mb: u64,
    pub gpus: Vec<String>,
    pub ffmpeg_version: String,
    pub ffmpeg_hwaccels: Vec<String>,
}

#[tauri::command]
pub fn get_system_info(state: State<'_, AppState>) -> Result<SystemInfo, String> {
    if let Ok(guard) = state.cached_system_info.lock() {
        if let Some(cached) = &*guard {
            let mut info = cached.clone();
            #[cfg(target_os = "windows")]
            {
                #[repr(C)]
                struct MEMORYSTATUSEX {
                    dw_length: u32,
                    dw_memory_load: u32,
                    ull_total_phys: u64,
                    ull_avail_phys: u64,
                    ull_total_page_file: u64,
                    ull_avail_page_file: u64,
                    ull_total_virtual: u64,
                    ull_avail_virtual: u64,
                    ull_avail_extended_virtual: u64,
                }
                unsafe extern "system" {
                    fn GlobalMemoryStatusEx(lp_buffer: *mut MEMORYSTATUSEX) -> i32;
                }
                let mut status = MEMORYSTATUSEX {
                    dw_length: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
                    dw_memory_load: 0,
                    ull_total_phys: 0,
                    ull_avail_phys: 0,
                    ull_total_page_file: 0,
                    ull_avail_page_file: 0,
                    ull_total_virtual: 0,
                    ull_avail_virtual: 0,
                    ull_avail_extended_virtual: 0,
                };
                unsafe {
                    if GlobalMemoryStatusEx(&mut status) != 0 {
                        info.free_ram_mb = status.ull_avail_phys / (1024 * 1024);
                    }
                }
            }
            return Ok(info);
        }
    }

    let app_name = "Axion Studio".to_string();
    let app_version = "0.1.0".to_string();
    let os_name = std::env::consts::OS.to_string();
    let architecture = std::env::consts::ARCH.to_string();
    let computer_name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "localhost".to_string());

    let cpu_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);

    // Read CPU Model
    let mut cpu_model = std::env::var("PROCESSOR_IDENTIFIER").unwrap_or_else(|_| "Unknown CPU".to_string());
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(out) = Command::new("reg")
            .args(["query", r"HKLM\HARDWARE\DESCRIPTION\System\CentralProcessor\0", "/v", "ProcessorNameString"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if line.contains("ProcessorNameString") {
                    if let Some(pos) = line.find("REG_SZ") {
                        let name = line[pos + 6..].trim();
                        if !name.is_empty() {
                            cpu_model = name.to_string();
                        }
                    }
                }
            }
        }
    }

    // Read Memory status
    let mut total_ram_mb = 0u64;
    let mut free_ram_mb = 0u64;
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct MEMORYSTATUSEX {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }
        unsafe extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MEMORYSTATUSEX) -> i32;
        }
        let mut status = MEMORYSTATUSEX {
            dw_length: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        unsafe {
            if GlobalMemoryStatusEx(&mut status) != 0 {
                total_ram_mb = status.ull_total_phys / (1024 * 1024);
                free_ram_mb = status.ull_avail_phys / (1024 * 1024);
            }
        }
    }

    // Read OS Version on Windows
    let mut os_version = "Windows".to_string();
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(out) = Command::new("cmd")
            .args(["/c", "ver"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !text.is_empty() {
                os_version = text;
            }
        }
    }

    // Read GPUs on Windows via fast registry query (10ms instead of 2000ms PowerShell)
    let mut gpus = Vec::new();
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(out) = Command::new("reg")
            .args(["query", r"HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}", "/s", "/v", "DriverDesc"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if line.contains("DriverDesc") {
                    if let Some(pos) = line.find("REG_SZ") {
                        let name = line[pos + 6..].trim();
                        if !name.is_empty() && !gpus.contains(&name.to_string()) {
                            gpus.push(name.to_string());
                        }
                    }
                }
            }
        }
    }

    // Read FFmpeg version and hardware accelerations
    let mut ffmpeg_version = "FFmpeg (Baked-in)".to_string();
    let mut ffmpeg_hwaccels = Vec::new();
    let ffmpeg_path = Exporter::resolve_ffmpeg_path();
    if !ffmpeg_path.is_empty() {
        use std::process::Command;
        #[cfg(target_os = "windows")]
        use std::os::windows::process::CommandExt;
        #[cfg(target_os = "windows")]
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let mut cmd = Command::new(&ffmpeg_path);
        cmd.arg("-version");
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = cmd.output() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(first_line) = text.lines().next() {
                ffmpeg_version = first_line.to_string();
            }
        }

        let mut hw_cmd = Command::new(&ffmpeg_path);
        hw_cmd.arg("-hwaccels");
        #[cfg(target_os = "windows")]
        hw_cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = hw_cmd.output() {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut collecting = false;
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.contains("Hardware acceleration methods:") {
                    collecting = true;
                    continue;
                }
                if collecting && !trimmed.is_empty() {
                    ffmpeg_hwaccels.push(trimmed.to_string());
                }
            }
        }
    }

    let info = SystemInfo {
        app_name,
        app_version,
        os_name,
        os_version,
        architecture,
        computer_name,
        cpu_model,
        cpu_threads,
        total_ram_mb,
        free_ram_mb,
        gpus,
        ffmpeg_version,
        ffmpeg_hwaccels,
    };

    if let Ok(mut guard) = state.cached_system_info.lock() {
        *guard = Some(info.clone());
    }

    Ok(info)
}

#[tauri::command]
pub fn new_project(state: State<'_, AppState>) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    *proj = Project::default();
    if let Ok(mut current_path) = state.current_project_path.lock() {
        *current_path = None;
    }
    Ok(proj.clone())
}

#[tauri::command]
pub fn window_minimize(window: tauri::Window) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_toggle_maximize(window: tauri::Window) -> Result<bool, String> {
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub fn window_close(window: tauri::Window) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_start_dragging(window: tauri::Window) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_window_effects(window: tauri::Window, effect: Option<String>) -> Result<(), String> {
    let _ = window.set_effects(None);
    match effect.as_deref() {
        Some("winui") | Some("mica") => {
            let config = tauri::utils::config::WindowEffectsConfig {
                effects: vec![tauri::window::Effect::Mica, tauri::window::Effect::Acrylic],
                state: None,
                radius: None,
                color: None,
                interactive: false,
            };
            let _ = window.set_effects(Some(config));
        }
        Some("macos") | Some("acrylic") | Some("blur") => {
            let config = tauri::utils::config::WindowEffectsConfig {
                effects: vec![tauri::window::Effect::Acrylic, tauri::window::Effect::Blur],
                state: None,
                radius: None,
                color: Some(tauri::utils::config::Color(18, 18, 24, 120)),
                interactive: false,
            };
            let _ = window.set_effects(Some(config));
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn is_window_maximized(window: tauri::Window) -> Result<bool, String> {
    Ok(window.is_maximized().unwrap_or(false))
}

#[tauri::command]
pub fn set_clip_transform(
    state: State<'_, AppState>,
    clip_id: String,
    scale: Option<f64>,
    rotation: Option<f64>,
    anchor_x: Option<f64>,
    anchor_y: Option<f64>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_clip_transform(&clip_id, scale, rotation, anchor_x, anchor_y)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn add_or_update_keyframe(
    state: State<'_, AppState>,
    clip_id: String,
    property: String,
    time: f64,
    value: f64,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.add_or_update_keyframe(&clip_id, &property, time, value)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn clear_property_keyframes(
    state: State<'_, AppState>,
    clip_id: String,
    property: String,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.clear_property_keyframes(&clip_id, &property)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn delete_keyframe(
    state: State<'_, AppState>,
    clip_id: String,
    keyframe_id: String,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.delete_keyframe(&clip_id, &keyframe_id)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn add_adjustment_layer(
    state: State<'_, AppState>,
    track_id: Option<String>,
    timeline_in: f64,
    duration: f64,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.add_adjustment_layer(track_id, timeline_in, duration)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn set_project_settings(
    state: State<'_, AppState>,
    width: u32,
    height: u32,
    fps: f64,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.update_settings(width, height, fps);
    Ok(proj.clone())
}

#[tauri::command]
pub fn create_adjustment_layer_asset(
    state: State<'_, AppState>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.ensure_adjustment_layer_asset();
    Ok(proj.clone())
}

#[tauri::command]
pub fn add_subtitle(
    state: State<'_, AppState>,
    start: f64,
    end: f64,
    text: String,
    words: Option<Vec<SubtitleWord>>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.add_subtitle(start, end, text, words);
    Ok(proj.clone())
}

#[tauri::command]
pub fn update_subtitle(
    state: State<'_, AppState>,
    id: String,
    start: Option<f64>,
    end: Option<f64>,
    text: Option<String>,
    words: Option<Vec<SubtitleWord>>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.update_subtitle(&id, start, end, text, words)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn split_subtitle(
    state: State<'_, AppState>,
    id: String,
    split_time: f64,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.split_subtitle(&id, split_time)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn merge_subtitles(
    state: State<'_, AppState>,
    id_a: String,
    id_b: String,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.merge_subtitles(&id_a, &id_b)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn delete_subtitle(
    state: State<'_, AppState>,
    id: String,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.delete_subtitle(&id)?;
    Ok(proj.clone())
}

#[tauri::command]
pub fn clear_subtitles(
    state: State<'_, AppState>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.clear_subtitles();
    Ok(proj.clone())
}

#[tauri::command]
pub fn set_subtitles(
    state: State<'_, AppState>,
    subtitles: Vec<SubtitleItem>,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.set_subtitles(subtitles);
    Ok(proj.clone())
}

#[tauri::command]
pub fn update_subtitle_style(
    state: State<'_, AppState>,
    style: SubtitleStyle,
) -> Result<Project, String> {
    push_undo(&state);
    let mut proj = state.project.lock().map_err(|e| e.to_string())?;
    proj.update_subtitle_style(style);
    Ok(proj.clone())
}

#[tauri::command]
pub fn import_srt_file(
    state: State<'_, AppState>,
) -> Result<Project, String> {
    let file = rfd::FileDialog::new()
        .add_filter("Subtitle Files (*.srt, *.vtt)", &["srt", "vtt"])
        .set_title("Import Subtitle File")
        .pick_file();

    if let Some(path) = file {
        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read subtitle file: {}", e))?;
        let parsed = Project::parse_srt(&content);
        if parsed.is_empty() {
            return Err("No valid subtitle blocks found in file".to_string());
        }
        push_undo(&state);
        let mut proj = state.project.lock().map_err(|e| e.to_string())?;
        proj.set_subtitles(parsed);
        Ok(proj.clone())
    } else {
        let proj = state.project.lock().map_err(|e| e.to_string())?;
        Ok(proj.clone())
    }
}

#[tauri::command]
pub fn export_subtitles_file(
    state: State<'_, AppState>,
    format: String,
) -> Result<String, String> {
    let proj = state.project.lock().map_err(|e| e.to_string())?.clone();
    if proj.subtitles.is_empty() {
        return Err("Project has no subtitles to export".to_string());
    }

    let is_vtt = format.to_lowercase() == "vtt";
    let ext = if is_vtt { "vtt" } else { "srt" };
    let content = if is_vtt { proj.export_vtt() } else { proj.export_srt() };

    let file = rfd::FileDialog::new()
        .add_filter(&format!("Subtitle File (*.{})", ext), &[ext])
        .set_file_name(&format!("{}.{}", proj.name.replace(' ', "_"), ext))
        .set_title(&format!("Export Subtitles as .{}", ext))
        .save_file();

    if let Some(path) = file {
        std::fs::write(&path, content)
            .map_err(|e| format!("Failed to write subtitle file: {}", e))?;
        Ok(path.to_string_lossy().to_string())
    } else {
        Err("Export cancelled by user".to_string())
    }
}

#[tauri::command]
pub fn extract_timeline_audio_for_transcription(
    state: State<'_, AppState>,
    range_in: Option<f64>,
    range_out: Option<f64>,
) -> Result<String, String> {
    let proj = state.project.lock().map_err(|e| e.to_string())?.clone();
    let ffmpeg_exe = Exporter::resolve_ffmpeg_path();
    
    let temp_dir = std::env::temp_dir();
    let out_wav = temp_dir.join(format!("axion_speech_{}.wav", uuid::Uuid::new_v4()));
    let out_wav_str = out_wav.to_string_lossy().to_string();

    let mut input_args = Vec::new();
    let mut filter_parts = Vec::new();
    let mut a_labels = Vec::new();
    let mut idx = 0;

    let total_dur = Exporter::get_timeline_duration(&proj);
    let start_t = range_in.unwrap_or(0.0).max(0.0);
    let end_t = range_out.unwrap_or(total_dur).min(total_dur);
    let duration = (end_t - start_t).max(0.1);

    for track in &proj.timeline.audio_tracks {
        if track.muted { continue; }
        for clip in &track.clips {
            if !clip.enabled { continue; }
            if let Some(media) = proj.media_pool.get(&clip.media_id) {
                input_args.push("-ss".to_string());
                input_args.push(format!("{:.3}", clip.source_in));
                input_args.push("-t".to_string());
                input_args.push(format!("{:.3}", clip.timeline_out - clip.timeline_in));
                input_args.push("-i".to_string());
                input_args.push(media.original_path.clone());

                let delay = (clip.timeline_in * 1000.0).round() as i64;
                let lbl = format!("a{}", idx);
                filter_parts.push(format!("[{}:a]adelay={}|{}[{}]", idx, delay, delay, lbl));
                a_labels.push(lbl);
                idx += 1;
            }
        }
    }

    for track in &proj.timeline.video_tracks {
        for clip in &track.clips {
            if !clip.enabled || clip.linked_clip_id.is_some() { continue; }
            if let Some(media) = proj.media_pool.get(&clip.media_id) {
                if media.has_audio {
                    input_args.push("-ss".to_string());
                    input_args.push(format!("{:.3}", clip.source_in));
                    input_args.push("-t".to_string());
                    input_args.push(format!("{:.3}", clip.timeline_out - clip.timeline_in));
                    input_args.push("-i".to_string());
                    input_args.push(media.original_path.clone());

                    let delay = (clip.timeline_in * 1000.0).round() as i64;
                    let lbl = format!("a{}", idx);
                    filter_parts.push(format!("[{}:a]adelay={}|{}[{}]", idx, delay, delay, lbl));
                    a_labels.push(lbl);
                    idx += 1;
                }
            }
        }
    }

    let mut cmd = std::process::Command::new(&ffmpeg_exe);
    cmd.arg("-y");

    if a_labels.is_empty() {
        cmd.args(["-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", &format!("{:.2}", duration), &out_wav_str]);
    } else {
        for a in &input_args {
            cmd.arg(a);
        }
        let amix_inputs = a_labels.iter().map(|l| format!("[{}]", l)).collect::<Vec<_>>().join("");
        let filter_str = if a_labels.len() == 1 {
            format!("{}[{}]aformat=sample_rates=16000:channel_layouts=mono[outa]", filter_parts.join(";"), a_labels[0])
        } else {
            format!("{};{}amix=inputs={}:duration=longest,aformat=sample_rates=16000:channel_layouts=mono[outa]", filter_parts.join(";"), amix_inputs, a_labels.len())
        };

        cmd.args(["-filter_complex", &filter_str, "-map", "[outa]", "-ss", &format!("{:.3}", start_t), "-t", &format!("{:.3}", duration), "-ar", "16000", "-ac", "1", &out_wav_str]);
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let output = cmd.output().map_err(|e| format!("Failed to run FFmpeg: {}", e))?;
    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg audio extraction failed: {}", err_msg));
    }

    Ok(out_wav_str)
}

#[tauri::command]
pub fn detect_speech_segments(
    audio_path: String,
    noise_db: Option<f64>,
    silence_min_dur: Option<f64>,
) -> Result<Vec<SubtitleItem>, String> {
    let ffmpeg_exe = Exporter::resolve_ffmpeg_path();
    let db = noise_db.unwrap_or(-30.0);
    let min_dur = silence_min_dur.unwrap_or(0.35);

    let filter_arg = format!("silencedetect=noise={}dB:d={:.2}", db, min_dur);

    let mut cmd = std::process::Command::new(&ffmpeg_exe);
    cmd.args(["-i", &audio_path, "-af", &filter_arg, "-f", "null", "-"]);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let output = cmd.output().map_err(|e| format!("Failed to run silencedetect: {}", e))?;
    let stderr = String::from_utf8_lossy(&output.stderr);

    let mut silences: Vec<(f64, f64)> = Vec::new();
    let mut current_silence_start: Option<f64> = None;

    for line in stderr.lines() {
        if line.contains("silence_start:") {
            if let Some(pos) = line.find("silence_start:") {
                let val_str = line[pos + "silence_start:".len()..].trim();
                let num_str = val_str.split_whitespace().next().unwrap_or("0");
                if let Ok(val) = num_str.parse::<f64>() {
                    current_silence_start = Some(val);
                }
            }
        } else if line.contains("silence_end:") {
            if let Some(pos) = line.find("silence_end:") {
                let rest = line[pos + "silence_end:".len()..].trim();
                let num_str = rest.split('|').next().unwrap_or("0").trim();
                if let Ok(end_val) = num_str.parse::<f64>() {
                    let start_val = current_silence_start.unwrap_or(0.0);
                    silences.push((start_val, end_val));
                    current_silence_start = None;
                }
            }
        }
    }

    let mut speech_intervals: Vec<(f64, f64)> = Vec::new();
    let mut last_speech_start = 0.0;

    for (s_start, s_end) in silences {
        if s_start > last_speech_start + 0.3 {
            speech_intervals.push((last_speech_start, s_start));
        }
        last_speech_start = s_end;
    }

    let total_audio_dur = if let Some(d_pos) = stderr.find("Duration: ") {
        let d_str = &stderr[d_pos + 10..];
        let d_val = d_str.split(',').next().unwrap_or("").trim();
        let parts: Vec<&str> = d_val.split(':').collect();
        if parts.len() == 3 {
            let h: f64 = parts[0].parse().unwrap_or(0.0);
            let m: f64 = parts[1].parse().unwrap_or(0.0);
            let s: f64 = parts[2].parse().unwrap_or(0.0);
            h * 3600.0 + m * 60.0 + s
        } else {
            last_speech_start + 1.0
        }
    } else {
        last_speech_start + 1.0
    };

    if total_audio_dur > last_speech_start + 0.3 {
        speech_intervals.push((last_speech_start, total_audio_dur));
    }

    let mut final_items = Vec::new();
    let mut count = 1;

    for (sp_start, sp_end) in speech_intervals {
        let dur = sp_end - sp_start;
        if dur > 4.5 {
            let num_splits = (dur / 3.0).ceil() as usize;
            let split_dur = dur / num_splits as f64;
            for i in 0..num_splits {
                let sub_s = sp_start + (i as f64 * split_dur);
                let sub_e = sub_s + split_dur;
                let text = format!("Subtitle segment {}", count);
                let words = Project::generate_default_words(&text, sub_s, sub_e);
                final_items.push(SubtitleItem {
                    id: uuid::Uuid::new_v4().to_string(),
                    start: sub_s,
                    end: sub_e,
                    text,
                    words,
                });
                count += 1;
            }
        } else if dur >= 0.25 {
            let text = format!("Subtitle segment {}", count);
            let words = Project::generate_default_words(&text, sp_start, sp_end);
            final_items.push(SubtitleItem {
                id: uuid::Uuid::new_v4().to_string(),
                start: sp_start,
                end: sp_end,
                text,
                words,
            });
            count += 1;
        }
    }

    Ok(final_items)
}



