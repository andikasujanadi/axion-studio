use crate::model::Project;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RenderProgress {
    pub percentage: f64,
    pub current_time_sec: f64,
    pub total_duration_sec: f64,
    pub fps: f64,
    pub speed: String,
    pub frame: u64,
    pub bitrate_kbps: f64,
    pub total_size_bytes: u64,
    pub elapsed_sec: f64,
    pub eta_sec: f64,
    pub phase: String, // "preparing", "rendering", "finalizing", "complete", "cancelled", "error"
    pub log_line: Option<String>,
    pub error: Option<String>,
    pub output_path: String,
}

pub struct Exporter;

impl Exporter {
    /// Calculates the maximum timeline duration based on active video and audio clips
    pub fn get_timeline_duration(project: &Project) -> f64 {
        let mut total_duration: f64 = 0.0;
        for track in &project.timeline.video_tracks {
            if !track.visible {
                continue;
            }
            for clip in &track.clips {
                if !clip.enabled {
                    continue;
                }
                if clip.timeline_out > total_duration {
                    total_duration = clip.timeline_out;
                }
            }
        }
        for track in &project.timeline.audio_tracks {
            if track.muted {
                continue;
            }
            for clip in &track.clips {
                if !clip.enabled {
                    continue;
                }
                if clip.timeline_out > total_duration {
                    total_duration = clip.timeline_out;
                }
            }
        }
        if total_duration <= 0.0 {
            1.0
        } else {
            total_duration
        }
    }
    /// Resolves the bundled or local FFmpeg executable path
    pub fn resolve_ffmpeg_path() -> String {
        // 1. Check adjacent to current running binary (for packaged app or target/debug)
        if let Ok(exe_path) = std::env::current_exe() {
            if let Some(exe_dir) = exe_path.parent() {
                let direct = exe_dir.join("ffmpeg.exe");
                if direct.exists() {
                    return direct.to_string_lossy().to_string();
                }
                let in_bin = exe_dir.join("bin").join("ffmpeg.exe");
                if in_bin.exists() {
                    return in_bin.to_string_lossy().to_string();
                }
            }
        }

        // 2. Check local project relative paths
        let candidates = [
            "src-tauri/bin/ffmpeg.exe",
            "bin/ffmpeg.exe",
            "src-tauri/target/debug/ffmpeg.exe",
            "src-tauri/target/release/ffmpeg.exe",
            "ffmpeg.exe",
        ];

        for c in &candidates {
            let p = Path::new(c);
            if p.exists() {
                if let Ok(abs) = std::fs::canonicalize(p) {
                    let mut s = abs.to_string_lossy().to_string();
                    if s.starts_with(r"\\?\") {
                        s = s[4..].to_string();
                    }
                    return s;
                }
                return c.to_string();
            }
        }

        // 3. Fallback to system PATH
        "ffmpeg".to_string()
    }

    /// Generates individual command line arguments for FFmpeg with optional In/Out range
    pub fn generate_ffmpeg_args(
        project: &Project,
        output_path: &str,
        range_in: Option<f64>,
        range_out: Option<f64>,
    ) -> Result<Vec<String>, String> {
        let mut active_video_clips = Vec::new();
        let mut active_audio_clips = Vec::new();

        for track in &project.timeline.video_tracks {
            if !track.visible {
                continue;
            }
            for clip in &track.clips {
                if !clip.enabled {
                    continue;
                }
                if let Some(media) = project.media_pool.get(&clip.media_id) {
                    active_video_clips.push((track, clip, media));
                }
            }
        }

        for track in &project.timeline.audio_tracks {
            if track.muted {
                continue;
            }
            for clip in &track.clips {
                if !clip.enabled {
                    continue;
                }
                if let Some(media) = project.media_pool.get(&clip.media_id) {
                    active_audio_clips.push((track, clip, media));
                }
            }
        }

        if active_video_clips.is_empty() && active_audio_clips.is_empty() {
            return Err("Timeline has no active media to export".to_string());
        }

        let timeline_duration = Self::get_timeline_duration(project);
        let start_time = range_in.unwrap_or(0.0).max(0.0);
        let end_time = range_out.unwrap_or(timeline_duration).min(timeline_duration);
        let export_duration = if end_time > start_time {
            end_time - start_time
        } else {
            timeline_duration
        };

        let mut args = vec!["-y".to_string()];
        let mut filter_complex = Vec::new();
        let mut video_labels = Vec::new();
        let mut audio_labels = Vec::new();
        let mut input_index = 0;

        let first_audio_track = project.timeline.audio_tracks.first();

        // Process video/image clips
        for (_track, clip, media) in &active_video_clips {
            let duration = clip.timeline_out - clip.timeline_in;
            args.push("-ss".to_string());
            args.push(format!("{:.3}", clip.source_in));
            args.push("-t".to_string());
            args.push(format!("{:.3}", duration));
            args.push("-i".to_string());
            args.push(media.original_path.clone());

            let out_v_label = format!("v{}", input_index);
            let pts_delay = (clip.timeline_in * 1000.0).round() as i64;

            filter_complex.push(format!(
                "[{}:v]scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS+({}/1000)/TB[{}]",
                input_index, project.width, project.height, project.width, project.height, pts_delay, out_v_label
            ));

            video_labels.push((clip.timeline_in, out_v_label));

            // Include attached audio from video clip if not separated into an independent audio track clip
            if media.has_audio && clip.linked_clip_id.is_none() {
                let assigned_track_id = clip
                    .assigned_audio_track_id
                    .as_ref()
                    .or_else(|| first_audio_track.map(|t| &t.id));

                let assigned_track = assigned_track_id
                    .and_then(|tid| project.timeline.audio_tracks.iter().find(|t| &t.id == tid));

                if let Some(aud_track) = assigned_track {
                    if !aud_track.muted {
                        let out_a_label = format!("a_att_{}", input_index);
                        let delay_ms = (clip.timeline_in * 1000.0).round() as i64;
                        let effective_volume = clip.volume * aud_track.volume;

                        filter_complex.push(format!(
                            "[{}:a]volume={:.2},adelay={}|{}[{}]",
                            input_index, effective_volume, delay_ms, delay_ms, out_a_label
                        ));

                        audio_labels.push(out_a_label);
                    }
                }
            }

            input_index += 1;
        }

        // Process separated / standalone audio clips
        for (track, clip, media) in &active_audio_clips {
            let duration = clip.timeline_out - clip.timeline_in;
            args.push("-ss".to_string());
            args.push(format!("{:.3}", clip.source_in));
            args.push("-t".to_string());
            args.push(format!("{:.3}", duration));
            args.push("-i".to_string());
            args.push(media.original_path.clone());

            let out_label = format!("a{}", input_index);
            let delay_ms = (clip.timeline_in * 1000.0).round() as i64;
            let effective_volume = clip.volume * track.volume;

            filter_complex.push(format!(
                "[{}:a]volume={:.2},adelay={}|{}[{}]",
                input_index, effective_volume, delay_ms, delay_ms, out_label
            ));

            audio_labels.push(out_label);
            input_index += 1;
        }

        // Composite video layers: start with black background, overlay clips
        let mut final_v_label = "vout".to_string();
        if !video_labels.is_empty() {
            video_labels.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());

            filter_complex.push(format!(
                "color=s={}x{}:c=black:r={}:d={:.3}[bg]",
                project.width, project.height, project.fps, timeline_duration
            ));

            let mut prev_label = "bg".to_string();
            for (idx, (_, label)) in video_labels.iter().enumerate() {
                let next_label = if idx == video_labels.len() - 1 {
                    "vout".to_string()
                } else {
                    format!("ov{}", idx)
                };
                filter_complex.push(format!(
                    "[{}][{}]overlay=shortest=0:eof_action=pass[{}]",
                    prev_label, label, next_label
                ));
                prev_label = next_label;
            }

            // Burn-in subtitles if present
            if !project.subtitles.is_empty() {
                let temp_srt = std::env::temp_dir().join(format!("axion_sub_{}.srt", uuid::Uuid::new_v4()));
                if std::fs::write(&temp_srt, project.export_srt()).is_ok() {
                    let temp_srt_escaped = temp_srt.to_string_lossy().replace('\\', "/").replace(':', "\\:");
                    let font_size = (project.subtitle_style.font_size * 0.8).round() as u32;
                    let stroke_w = if project.subtitle_style.stroke_enabled {
                        project.subtitle_style.stroke_width.round() as u32
                    } else {
                        0
                    };
                    let force_style = format!(
                        "FontSize={},PrimaryColour=&H00FFFFFF&,OutlineColour=&H00000000&,BorderStyle=1,Outline={}",
                        font_size, stroke_w
                    );
                    filter_complex.push(format!(
                        "[vout]subtitles='{}':force_style='{}'[vsubout]",
                        temp_srt_escaped, force_style
                    ));
                    final_v_label = "vsubout".to_string();
                }
            }
        }

        // Composite audio: mix all audio labels
        let final_a_label = "aout".to_string();
        if !audio_labels.is_empty() {
            let mut inputs_str = String::new();
            for lbl in &audio_labels {
                inputs_str.push_str(&format!("[{}]", lbl));
            }
            filter_complex.push(format!(
                "{}amix=inputs={}:duration=longest:dropout_transition=0[{}]",
                inputs_str,
                audio_labels.len(),
                final_a_label
            ));
        }

        if !filter_complex.is_empty() {
            args.push("-filter_complex".to_string());
            args.push(filter_complex.join("; "));
        }

        if !video_labels.is_empty() {
            args.push("-map".to_string());
            args.push(format!("[{}]", final_v_label));
        }
        if !audio_labels.is_empty() {
            args.push("-map".to_string());
            args.push(format!("[{}]", final_a_label));
        }

        args.push("-c:v".to_string());
        args.push("libx264".to_string());
        args.push("-preset".to_string());
        args.push("fast".to_string());
        args.push("-crf".to_string());
        args.push("20".to_string());
        args.push("-pix_fmt".to_string());
        args.push("yuv420p".to_string());
        args.push("-c:a".to_string());
        args.push("aac".to_string());
        args.push("-b:a".to_string());
        args.push("192k".to_string());
        if start_time > 0.001 {
            args.push("-ss".to_string());
            args.push(format!("{:.3}", start_time));
        }
        args.push("-t".to_string());
        args.push(format!("{:.3}", export_duration));
        args.push(output_path.to_string());

        Ok(args)
    }

    /// Generates a display-friendly FFmpeg command string
    pub fn generate_ffmpeg_command(
        project: &Project,
        output_path: &str,
        range_in: Option<f64>,
        range_out: Option<f64>,
    ) -> Result<String, String> {
        let ffmpeg_bin = Self::resolve_ffmpeg_path();
        let args = Self::generate_ffmpeg_args(project, output_path, range_in, range_out)?;
        let formatted_args = args
            .iter()
            .map(|a| if a.contains(' ') || a.contains(';') || a.contains('[') {
                format!("\"{}\"", a)
            } else {
                a.clone()
            })
            .collect::<Vec<_>>()
            .join(" ");

        Ok(format!("\"{}\" {}", ffmpeg_bin, formatted_args))
    }

    /// Executes export with real-time progress callbacks and cancel support
    pub fn execute_export_streaming<F, P>(
        project: &Project,
        output_path: &str,
        range_in: Option<f64>,
        range_out: Option<f64>,
        on_progress: F,
        is_cancelled: Arc<AtomicBool>,
        set_pid: P,
    ) -> Result<String, String>
    where
        F: Fn(RenderProgress) + Send + 'static,
        P: FnOnce(u32),
    {
        let ffmpeg_bin = Self::resolve_ffmpeg_path();
        let timeline_duration = Self::get_timeline_duration(project);
        let start_time = range_in.unwrap_or(0.0).max(0.0);
        let end_time = range_out.unwrap_or(timeline_duration).min(timeline_duration);
        let total_duration = if end_time > start_time {
            end_time - start_time
        } else {
            timeline_duration
        };
        let mut args = Self::generate_ffmpeg_args(project, output_path, range_in, range_out)?;

        // Insert progress reporting parameters right after "-y"
        args.insert(1, "-nostats".to_string());
        args.insert(1, "pipe:1".to_string());
        args.insert(1, "-progress".to_string());

        // Verify if resolved FFmpeg binary runs
        let ffmpeg_check = Command::new(&ffmpeg_bin).arg("-version").output();
        if ffmpeg_check.is_err() {
            let cmd_str = Self::generate_ffmpeg_command(project, output_path, range_in, range_out)?;
            let script_path = format!("{}.bat", output_path);
            let _ = std::fs::write(&script_path, format!("@echo off\n{}\npause\n", cmd_str));
            let err_msg = format!(
                "FFmpeg executable not found at '{}'. An export script was generated at:\n{}",
                ffmpeg_bin, script_path
            );
            on_progress(RenderProgress {
                percentage: 0.0,
                current_time_sec: 0.0,
                total_duration_sec: total_duration,
                fps: 0.0,
                speed: "0x".to_string(),
                frame: 0,
                bitrate_kbps: 0.0,
                total_size_bytes: 0,
                elapsed_sec: 0.0,
                eta_sec: 0.0,
                phase: "error".to_string(),
                log_line: None,
                error: Some(err_msg.clone()),
                output_path: output_path.to_string(),
            });
            return Err(err_msg);
        }

        // Notify initial preparing phase
        on_progress(RenderProgress {
            percentage: 0.0,
            current_time_sec: 0.0,
            total_duration_sec: total_duration,
            fps: 0.0,
            speed: "0x".to_string(),
            frame: 0,
            bitrate_kbps: 0.0,
            total_size_bytes: 0,
            elapsed_sec: 0.0,
            eta_sec: 0.0,
            phase: "preparing".to_string(),
            log_line: Some("Initializing video encoding pipeline...".to_string()),
            error: None,
            output_path: output_path.to_string(),
        });

        let mut cmd = Command::new(&ffmpeg_bin);
        cmd.args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch export process: {}", e))?;

        let pid = child.id();
        set_pid(pid);

        let stdout = child.stdout.take().ok_or("Failed to capture FFmpeg stdout")?;
        let stderr = child.stderr.take().ok_or("Failed to capture FFmpeg stderr")?;

        let recent_logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let recent_logs_clone = recent_logs.clone();

        // Spawn thread to read stderr (ffmpeg logging output)
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().flatten() {
                if let Ok(mut logs) = recent_logs_clone.lock() {
                    logs.push(line);
                    if logs.len() > 100 {
                        logs.remove(0);
                    }
                }
            }
        });

        let start_time = Instant::now();
        let mut cur_frame: u64 = 0;
        let mut cur_fps: f64 = 0.0;
        let mut cur_speed: String = "0x".to_string();
        let mut cur_time_sec: f64 = 0.0;
        let mut cur_bitrate_kbps: f64 = 0.0;
        let mut cur_size_bytes: u64 = 0;

        let reader = BufReader::new(stdout);
        for line_result in reader.lines() {
            if is_cancelled.load(Ordering::SeqCst) {
                let _ = child.kill();
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    let _ = Command::new("taskkill")
                        .args(["/F", "/T", "/PID", &pid.to_string()])
                        .creation_flags(0x08000000)
                        .output();
                }
                on_progress(RenderProgress {
                    percentage: 0.0,
                    current_time_sec: cur_time_sec,
                    total_duration_sec: total_duration,
                    fps: cur_fps,
                    speed: cur_speed,
                    frame: cur_frame,
                    bitrate_kbps: cur_bitrate_kbps,
                    total_size_bytes: cur_size_bytes,
                    elapsed_sec: start_time.elapsed().as_secs_f64(),
                    eta_sec: 0.0,
                    phase: "cancelled".to_string(),
                    log_line: Some("Render cancelled by user".to_string()),
                    error: None,
                    output_path: output_path.to_string(),
                });
                return Err("Export cancelled".to_string());
            }

            let line = match line_result {
                Ok(l) => l,
                Err(_) => break,
            };

            let parts: Vec<&str> = line.splitn(2, '=').collect();
            if parts.len() == 2 {
                let key = parts[0].trim();
                let val = parts[1].trim();

                match key {
                    "frame" => {
                        cur_frame = val.parse().unwrap_or(cur_frame);
                    }
                    "fps" => {
                        cur_fps = val.parse().unwrap_or(cur_fps);
                    }
                    "speed" => {
                        cur_speed = val.to_string();
                    }
                    "bitrate" => {
                        let clean = val.replace("kbits/s", "").trim().to_string();
                        cur_bitrate_kbps = clean.parse().unwrap_or(cur_bitrate_kbps);
                    }
                    "total_size" => {
                        cur_size_bytes = val.parse().unwrap_or(cur_size_bytes);
                    }
                    "out_time_us" => {
                        if let Ok(us) = val.parse::<i64>() {
                            cur_time_sec = (us as f64) / 1_000_000.0;
                        }
                    }
                    "progress" => {
                        let elapsed = start_time.elapsed().as_secs_f64();
                        let percent = ((cur_time_sec / total_duration) * 100.0).clamp(0.0, 99.9);
                        let speed_multiplier = cur_speed
                            .trim_end_matches('x')
                            .trim()
                            .parse::<f64>()
                            .unwrap_or(0.0);

                        let eta = if cur_time_sec > 0.05 && speed_multiplier > 0.05 {
                            ((total_duration - cur_time_sec).max(0.0) / speed_multiplier).max(0.0)
                        } else if cur_time_sec > 0.1 {
                            ((total_duration - cur_time_sec).max(0.0) * (elapsed / cur_time_sec)).max(0.0)
                        } else {
                            0.0
                        };

                        let phase = if val == "end" {
                            "finalizing".to_string()
                        } else {
                            "rendering".to_string()
                        };

                        on_progress(RenderProgress {
                            percentage: if val == "end" { 99.9 } else { percent },
                            current_time_sec: cur_time_sec,
                            total_duration_sec: total_duration,
                            fps: cur_fps,
                            speed: cur_speed.clone(),
                            frame: cur_frame,
                            bitrate_kbps: cur_bitrate_kbps,
                            total_size_bytes: cur_size_bytes,
                            elapsed_sec: elapsed,
                            eta_sec: eta,
                            phase,
                            log_line: None,
                            error: None,
                            output_path: output_path.to_string(),
                        });
                    }
                    _ => {}
                }
            }
        }

        let status = child.wait().map_err(|e| format!("Failed to wait for export process: {}", e))?;

        if is_cancelled.load(Ordering::SeqCst) {
            return Err("Export cancelled".to_string());
        }

        let elapsed = start_time.elapsed().as_secs_f64();
        if status.success() {
            let final_size = std::fs::metadata(output_path).map(|m| m.len()).unwrap_or(cur_size_bytes);
            on_progress(RenderProgress {
                percentage: 100.0,
                current_time_sec: total_duration,
                total_duration_sec: total_duration,
                fps: cur_fps,
                speed: cur_speed,
                frame: cur_frame,
                bitrate_kbps: cur_bitrate_kbps,
                total_size_bytes: final_size,
                elapsed_sec: elapsed,
                eta_sec: 0.0,
                phase: "complete".to_string(),
                log_line: Some("Export finished successfully".to_string()),
                error: None,
                output_path: output_path.to_string(),
            });
            Ok(format!("Export completed successfully to:\n{}", output_path))
        } else {
            let error_summary = if let Ok(logs) = recent_logs.lock() {
                let tail = logs.iter().rev().take(15).cloned().collect::<Vec<_>>();
                tail.into_iter().rev().collect::<Vec<_>>().join("\n")
            } else {
                "Unknown FFmpeg encoding error".to_string()
            };

            on_progress(RenderProgress {
                percentage: 0.0,
                current_time_sec: cur_time_sec,
                total_duration_sec: total_duration,
                fps: cur_fps,
                speed: cur_speed,
                frame: cur_frame,
                bitrate_kbps: cur_bitrate_kbps,
                total_size_bytes: cur_size_bytes,
                elapsed_sec: elapsed,
                eta_sec: 0.0,
                phase: "error".to_string(),
                log_line: None,
                error: Some(error_summary.clone()),
                output_path: output_path.to_string(),
            });

            Err(format!("FFmpeg export error:\n{}", error_summary))
        }
    }

    /// Legacy / synchronous entry point (delegates to execute_export_streaming)
    pub fn execute_export(project: &Project, output_path: &str) -> Result<String, String> {
        let is_cancelled = Arc::new(AtomicBool::new(false));
        Self::execute_export_streaming(project, output_path, None, None, |_| {}, is_cancelled, |_| {})
    }
}

