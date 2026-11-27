use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Marker {
    pub id: String,
    pub time: f64,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleWord {
    pub word: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleItem {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default)]
    pub words: Vec<SubtitleWord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleStyle {
    pub font_family: String,
    pub font_size: f64,
    pub font_weight: String,
    pub text_transform: String,
    pub color: String,
    pub stroke_color: String,
    pub stroke_width: f64,
    pub stroke_enabled: bool,
    pub bg_color: String,
    pub bg_enabled: bool,
    pub bg_padding: f64,
    pub bg_radius: f64,
    pub shadow_color: String,
    pub shadow_blur: f64,
    pub shadow_offset_x: f64,
    pub shadow_offset_y: f64,
    pub shadow_enabled: bool,
    pub position_y: f64,
    pub align: String,
    pub highlight_enabled: bool,
    pub highlight_color: String,
    pub highlight_bg: String,
    pub highlight_style: String,
}

impl Default for SubtitleStyle {
    fn default() -> Self {
        Self {
            font_family: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif".to_string(),
            font_size: 42.0,
            font_weight: "800".to_string(),
            text_transform: "uppercase".to_string(),
            color: "#ffffff".to_string(),
            stroke_color: "#000000".to_string(),
            stroke_width: 5.0,
            stroke_enabled: true,
            bg_color: "rgba(0, 0, 0, 0.65)".to_string(),
            bg_enabled: false,
            bg_padding: 8.0,
            bg_radius: 6.0,
            shadow_color: "rgba(0, 0, 0, 0.9)".to_string(),
            shadow_blur: 6.0,
            shadow_offset_x: 2.0,
            shadow_offset_y: 2.0,
            shadow_enabled: true,
            position_y: 0.85,
            align: "center".to_string(),
            highlight_enabled: true,
            highlight_color: "#fbbf24".to_string(),
            highlight_bg: "rgba(251, 191, 36, 0.25)".to_string(),
            highlight_style: "color".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub sample_rate: u32,
    pub media_pool: HashMap<String, MediaAsset>,
    pub timeline: Timeline,
    #[serde(default)]
    pub markers: Vec<Marker>,
    #[serde(default)]
    pub subtitles: Vec<SubtitleItem>,
    #[serde(default)]
    pub subtitle_style: SubtitleStyle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaAsset {
    pub id: String,
    pub original_path: String,
    pub file_name: String,
    pub media_type: MediaType,
    pub duration_seconds: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_audio: bool,
    pub file_size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum MediaType {
    Video,
    Audio,
    Image,
    Adjustment,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Timeline {
    pub video_tracks: Vec<Track>,
    pub audio_tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub track_type: TrackType,
    pub visible: bool,
    pub muted: bool,
    pub volume: f32, // 1.0 = 100%
    pub locked: bool,
    pub clips: Vec<Clip>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TrackType {
    Video,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Keyframe {
    pub id: String,
    pub property: String, // "scale", "rotation", "anchor_x", "anchor_y", "opacity", "volume"
    pub time: f64,
    pub value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Clip {
    pub id: String,
    pub media_id: String,
    pub track_id: String,
    
    // Timeline timestamps (seconds)
    pub timeline_in: f64,
    pub timeline_out: f64,
    
    // Non-destructive in/out points in the source file (seconds)
    pub source_in: f64,
    pub source_out: f64,
    
    // Controls
    pub enabled: bool,
    pub volume: f32, // 1.0 = 100%, 0.0 to 2.0
    pub speed: f64,  // default 1.0
    
    // Audio / Video linking
    pub linked_clip_id: Option<String>,

    #[serde(default)]
    pub assigned_audio_track_id: Option<String>,

    #[serde(default = "default_scale")]
    pub scale: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_anchor")]
    pub anchor_x: f64,
    #[serde(default = "default_anchor")]
    pub anchor_y: f64,
    #[serde(default, deserialize_with = "deserialize_keyframes")]
    pub keyframes: Vec<Keyframe>,
    #[serde(default)]
    pub is_adjustment: bool,
}

fn deserialize_keyframes<'de, D>(deserializer: D) -> Result<Vec<Keyframe>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum KeyframeItem {
        New(Keyframe),
        Legacy {
            id: String,
            time: f64,
            #[serde(default)]
            scale: Option<f64>,
            #[serde(default)]
            rotation: Option<f64>,
            #[serde(default)]
            anchor_x: Option<f64>,
            #[serde(default)]
            anchor_y: Option<f64>,
        },
    }

    let raw_items = match Vec::<KeyframeItem>::deserialize(deserializer) {
        Ok(items) => items,
        Err(_) => return Ok(Vec::new()),
    };

    let mut result = Vec::new();
    let mut legacy_items = Vec::new();

    for item in raw_items {
        match item {
            KeyframeItem::New(kf) => result.push(kf),
            KeyframeItem::Legacy {
                id,
                time,
                scale,
                rotation,
                anchor_x,
                anchor_y,
            } => {
                legacy_items.push((id, time, scale, rotation, anchor_x, anchor_y));
            }
        }
    }

    if !legacy_items.is_empty() {
        // Analyze legacy keyframes to determine which properties were actually animated / customized
        let has_varying_scale = legacy_items.len() > 1
            && legacy_items.windows(2).any(|w| (w[0].2.unwrap_or(1.0) - w[1].2.unwrap_or(1.0)).abs() > 0.001);
        let has_custom_scale = legacy_items.iter().any(|k| (k.2.unwrap_or(1.0) - 1.0).abs() > 0.001);
        let include_scale = has_varying_scale || has_custom_scale;

        let has_varying_rot = legacy_items.len() > 1
            && legacy_items.windows(2).any(|w| (w[0].3.unwrap_or(0.0) - w[1].3.unwrap_or(0.0)).abs() > 0.001);
        let has_custom_rot = legacy_items.iter().any(|k| k.3.unwrap_or(0.0).abs() > 0.001);
        let include_rot = has_varying_rot || has_custom_rot;

        let has_varying_anchor = legacy_items.len() > 1
            && legacy_items.windows(2).any(|w| {
                (w[0].4.unwrap_or(0.5) - w[1].4.unwrap_or(0.5)).abs() > 0.001
                    || (w[0].5.unwrap_or(0.5) - w[1].5.unwrap_or(0.5)).abs() > 0.001
            });
        let has_custom_anchor = legacy_items
            .iter()
            .any(|k| (k.4.unwrap_or(0.5) - 0.5).abs() > 0.001 || (k.5.unwrap_or(0.5) - 0.5).abs() > 0.001);
        let include_anchor = has_varying_anchor || has_custom_anchor;

        let fallback_scale = !include_scale && !include_rot && !include_anchor;

        for (id, time, scale, rotation, anchor_x, anchor_y) in legacy_items {
            if (include_scale || fallback_scale) && scale.is_some() {
                result.push(Keyframe {
                    id: format!("{}-scale", id),
                    property: "scale".to_string(),
                    time,
                    value: scale.unwrap(),
                });
            }
            if include_rot && rotation.is_some() {
                result.push(Keyframe {
                    id: format!("{}-rotation", id),
                    property: "rotation".to_string(),
                    time,
                    value: rotation.unwrap(),
                });
            }
            if include_anchor {
                if let Some(ax) = anchor_x {
                    result.push(Keyframe {
                        id: format!("{}-ax", id),
                        property: "anchor_x".to_string(),
                        time,
                        value: ax,
                    });
                }
                if let Some(ay) = anchor_y {
                    result.push(Keyframe {
                        id: format!("{}-ay", id),
                        property: "anchor_y".to_string(),
                        time,
                        value: ay,
                    });
                }
            }
        }
    }

    result.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    Ok(result)
}

fn default_scale() -> f64 {
    1.0
}

fn default_anchor() -> f64 {
    0.5
}

impl Default for Project {
    fn default() -> Self {
        Self::new("Untitled Project")
    }
}

impl Project {
    pub fn new(name: &str) -> Self {
        let v2_id = Uuid::new_v4().to_string();
        let v1_id = Uuid::new_v4().to_string();
        let a1_id = Uuid::new_v4().to_string();
        let a2_id = Uuid::new_v4().to_string();
        let mut proj = Self {
            name: name.to_string(),
            width: 1920,
            height: 1080,
            fps: 30.0,
            sample_rate: 48000,
            media_pool: HashMap::new(),
            timeline: Timeline {
                video_tracks: vec![
                    Track {
                        id: v2_id,
                        name: "V2 (Overlay)".to_string(),
                        track_type: TrackType::Video,
                        visible: true,
                        muted: false,
                        volume: 1.0,
                        locked: false,
                        clips: Vec::new(),
                    },
                    Track {
                        id: v1_id,
                        name: "V1 (Main)".to_string(),
                        track_type: TrackType::Video,
                        visible: true,
                        muted: false,
                        volume: 1.0,
                        locked: false,
                        clips: Vec::new(),
                    },
                ],
                audio_tracks: vec![
                    Track {
                        id: a1_id,
                        name: "A1 (Main Audio)".to_string(),
                        track_type: TrackType::Audio,
                        visible: true,
                        muted: false,
                        volume: 1.0,
                        locked: false,
                        clips: Vec::new(),
                    },
                    Track {
                        id: a2_id,
                        name: "Music / SFX".to_string(),
                        track_type: TrackType::Audio,
                        visible: true,
                        muted: false,
                        volume: 1.0,
                        locked: false,
                        clips: Vec::new(),
                    },
                ],
            },
            markers: Vec::new(),
            subtitles: Vec::new(),
            subtitle_style: SubtitleStyle::default(),
        };
        proj.recalculate_track_prefixes();
        proj
    }

    pub fn add_subtitle(
        &mut self,
        start: f64,
        end: f64,
        text: String,
        words: Option<Vec<SubtitleWord>>,
    ) -> SubtitleItem {
        let id = Uuid::new_v4().to_string();
        let bounded_start = start.max(0.0);
        let bounded_end = end.max(bounded_start + 0.1);
        
        let sub_words = words.unwrap_or_else(|| {
            Self::generate_default_words(&text, bounded_start, bounded_end)
        });

        let item = SubtitleItem {
            id,
            start: bounded_start,
            end: bounded_end,
            text,
            words: sub_words,
        };
        self.subtitles.push(item.clone());
        self.subtitles.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        item
    }

    pub fn generate_default_words(text: &str, start: f64, end: f64) -> Vec<SubtitleWord> {
        let tokens: Vec<&str> = text.split_whitespace().collect();
        if tokens.is_empty() {
            return Vec::new();
        }
        let total_duration = (end - start).max(0.1);
        let word_duration = total_duration / tokens.len() as f64;
        let mut result = Vec::new();
        for (i, token) in tokens.iter().enumerate() {
            let w_start = start + (i as f64 * word_duration);
            let w_end = w_start + word_duration;
            result.push(SubtitleWord {
                word: token.to_string(),
                start: w_start,
                end: w_end,
            });
        }
        result
    }

    pub fn update_subtitle(
        &mut self,
        id: &str,
        start: Option<f64>,
        end: Option<f64>,
        text: Option<String>,
        words: Option<Vec<SubtitleWord>>,
    ) -> Result<SubtitleItem, String> {
        let sub = self.subtitles.iter_mut().find(|s| s.id == id).ok_or_else(|| "Subtitle not found".to_string())?;
        if let Some(s) = start {
            sub.start = s.max(0.0);
        }
        if let Some(e) = end {
            sub.end = e.max(sub.start + 0.05);
        }
        if let Some(t) = text {
            sub.text = t;
            if words.is_none() {
                sub.words = Self::generate_default_words(&sub.text, sub.start, sub.end);
            }
        }
        if let Some(w) = words {
            sub.words = w;
        }
        let updated = sub.clone();
        self.subtitles.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        Ok(updated)
    }

    pub fn split_subtitle(&mut self, id: &str, split_time: f64) -> Result<(SubtitleItem, SubtitleItem), String> {
        let pos = self.subtitles.iter().position(|s| s.id == id).ok_or_else(|| "Subtitle not found".to_string())?;
        let sub = &self.subtitles[pos];
        if split_time <= sub.start + 0.05 || split_time >= sub.end - 0.05 {
            return Err(format!("Split time {:.2}s is outside subtitle boundaries [{:.2}s - {:.2}s]", split_time, sub.start, sub.end));
        }

        let orig_end = sub.end;
        let orig_text = sub.text.clone();
        let tokens: Vec<&str> = orig_text.split_whitespace().collect();
        
        let (text_a, text_b) = if tokens.len() > 1 {
            let ratio = (split_time - sub.start) / (orig_end - sub.start);
            let mid = ((tokens.len() as f64 * ratio).round() as usize).clamp(1, tokens.len() - 1);
            (tokens[..mid].join(" "), tokens[mid..].join(" "))
        } else {
            (orig_text.clone(), orig_text.clone())
        };

        let words_a: Vec<SubtitleWord> = sub.words.iter().filter(|w| w.end <= split_time).cloned().collect();
        let words_b: Vec<SubtitleWord> = sub.words.iter().filter(|w| w.start >= split_time).cloned().collect();

        let sub_a = SubtitleItem {
            id: sub.id.clone(),
            start: sub.start,
            end: split_time,
            text: text_a.clone(),
            words: if !words_a.is_empty() { words_a } else { Self::generate_default_words(&text_a, sub.start, split_time) },
        };

        let sub_b = SubtitleItem {
            id: Uuid::new_v4().to_string(),
            start: split_time,
            end: orig_end,
            text: text_b.clone(),
            words: if !words_b.is_empty() { words_b } else { Self::generate_default_words(&text_b, split_time, orig_end) },
        };

        self.subtitles[pos] = sub_a.clone();
        self.subtitles.insert(pos + 1, sub_b.clone());
        self.subtitles.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        Ok((sub_a, sub_b))
    }

    pub fn merge_subtitles(&mut self, id_a: &str, id_b: &str) -> Result<SubtitleItem, String> {
        let pos_a = self.subtitles.iter().position(|s| s.id == id_a).ok_or("First subtitle not found")?;
        let pos_b = self.subtitles.iter().position(|s| s.id == id_b).ok_or("Second subtitle not found")?;

        let (first_pos, second_pos) = if pos_a < pos_b { (pos_a, pos_b) } else { (pos_b, pos_a) };
        let second = self.subtitles.remove(second_pos);
        let first = &mut self.subtitles[first_pos];

        first.end = second.end.max(first.end);
        first.text = format!("{} {}", first.text.trim(), second.text.trim()).trim().to_string();
        first.words.extend(second.words);
        first.words.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        let merged = first.clone();
        Ok(merged)
    }

    pub fn delete_subtitle(&mut self, id: &str) -> Result<SubtitleItem, String> {
        let pos = self.subtitles.iter().position(|s| s.id == id).ok_or_else(|| "Subtitle not found".to_string())?;
        Ok(self.subtitles.remove(pos))
    }

    pub fn clear_subtitles(&mut self) {
        self.subtitles.clear();
    }

    pub fn set_subtitles(&mut self, items: Vec<SubtitleItem>) {
        self.subtitles = items;
        self.subtitles.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    }

    pub fn update_subtitle_style(&mut self, style: SubtitleStyle) {
        self.subtitle_style = style;
    }

    pub fn export_srt(&self) -> String {
        let mut out = String::new();
        for (i, sub) in self.subtitles.iter().enumerate() {
            out.push_str(&format!("{}\n", i + 1));
            out.push_str(&format!("{} --> {}\n", Self::format_srt_time(sub.start), Self::format_srt_time(sub.end)));
            out.push_str(&format!("{}\n\n", sub.text.trim()));
        }
        out
    }

    pub fn export_vtt(&self) -> String {
        let mut out = String::from("WEBVTT\n\n");
        for (i, sub) in self.subtitles.iter().enumerate() {
            out.push_str(&format!("{}\n", i + 1));
            out.push_str(&format!("{} --> {}\n", Self::format_vtt_time(sub.start), Self::format_vtt_time(sub.end)));
            out.push_str(&format!("{}\n\n", sub.text.trim()));
        }
        out
    }

    fn format_srt_time(seconds: f64) -> String {
        let total_ms = (seconds * 1000.0).round() as u64;
        let ms = total_ms % 1000;
        let total_sec = total_ms / 1000;
        let s = total_sec % 60;
        let total_min = total_sec / 60;
        let m = total_min % 60;
        let h = total_min / 60;
        format!("{:02}:{:02}:{:02},{:03}", h, m, s, ms)
    }

    fn format_vtt_time(seconds: f64) -> String {
        let total_ms = (seconds * 1000.0).round() as u64;
        let ms = total_ms % 1000;
        let total_sec = total_ms / 1000;
        let s = total_sec % 60;
        let total_min = total_sec / 60;
        let m = total_min % 60;
        let h = total_min / 60;
        format!("{:02}:{:02}:{:02}.{:03}", h, m, s, ms)
    }

    pub fn parse_srt(srt_content: &str) -> Vec<SubtitleItem> {
        let mut items = Vec::new();
        let normalized = srt_content.replace("\r\n", "\n").replace('\r', "\n");
        let blocks: Vec<&str> = normalized.split("\n\n").collect();

        for block in blocks {
            let lines: Vec<&str> = block.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
            if lines.len() >= 2 {
                let arrow_idx = lines.iter().position(|l| l.contains("-->"));
                if let Some(idx) = arrow_idx {
                    let time_line = lines[idx];
                    let parts: Vec<&str> = time_line.split("-->").collect();
                    if parts.len() == 2 {
                        let start = Self::parse_srt_timestamp(parts[0].trim());
                        let end = Self::parse_srt_timestamp(parts[1].trim());
                        let text = lines[idx + 1..].join("\n");
                        if !text.is_empty() && end > start {
                            let words = Self::generate_default_words(&text, start, end);
                            items.push(SubtitleItem {
                                id: Uuid::new_v4().to_string(),
                                start,
                                end,
                                text,
                                words,
                            });
                        }
                    }
                }
            }
        }
        items.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        items
    }

    fn parse_srt_timestamp(ts: &str) -> f64 {
        let cleaned = ts.replace(',', ".");
        let parts: Vec<&str> = cleaned.split(':').collect();
        if parts.len() == 3 {
            let h: f64 = parts[0].parse().unwrap_or(0.0);
            let m: f64 = parts[1].parse().unwrap_or(0.0);
            let s: f64 = parts[2].parse().unwrap_or(0.0);
            h * 3600.0 + m * 60.0 + s
        } else if parts.len() == 2 {
            let m: f64 = parts[0].parse().unwrap_or(0.0);
            let s: f64 = parts[1].parse().unwrap_or(0.0);
            m * 60.0 + s
        } else {
            parts[0].parse().unwrap_or(0.0)
        }
    }

    pub fn add_marker(&mut self, time: f64, name: Option<String>, color: Option<String>) -> Marker {
        let count = self.markers.len() + 1;
        let marker = Marker {
            id: Uuid::new_v4().to_string(),
            time: time.max(0.0),
            name: name.unwrap_or_else(|| format!("Marker {}", count)),
            color: color.unwrap_or_else(|| "#38bdf8".to_string()),
        };
        self.markers.push(marker.clone());
        self.markers.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap());
        marker
    }

    pub fn update_marker(&mut self, id: &str, time: Option<f64>, name: Option<String>, color: Option<String>) -> Result<Marker, String> {
        let marker = self.markers.iter_mut().find(|m| m.id == id).ok_or_else(|| "Marker not found".to_string())?;
        if let Some(t) = time {
            marker.time = t.max(0.0);
        }
        if let Some(n) = name {
            marker.name = n;
        }
        if let Some(c) = color {
            marker.color = c;
        }
        let updated = marker.clone();
        self.markers.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap());
        Ok(updated)
    }

    pub fn delete_marker(&mut self, id: &str) -> bool {
        let initial_len = self.markers.len();
        self.markers.retain(|m| m.id != id);
        self.markers.len() < initial_len
    }

    pub fn clear_markers(&mut self) {
        self.markers.clear();
    }

    pub fn add_media_asset(&mut self, path_str: &str) -> Result<MediaAsset, String> {
        let path = PathBuf::from(path_str);
        if !path.exists() {
            return Err(format!("File does not exist: {}", path_str));
        }

        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Unknown".to_string());

        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        let (media_type, has_audio, default_duration) = match ext.as_str() {
            "mp4" | "mkv" | "mov" | "webm" | "avi" | "wmv" | "flv" => (MediaType::Video, true, 10.0),
            "mp3" | "wav" | "aac" | "ogg" | "flac" | "m4a" => (MediaType::Audio, true, 10.0),
            "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" => (MediaType::Image, false, 5.0),
            _ => (MediaType::Video, true, 10.0),
        };

        let file_size_bytes = std::fs::metadata(&path)
            .map(|m| m.len())
            .unwrap_or(0);

        // Check if media already exists in pool by path
        for existing in self.media_pool.values() {
            if existing.original_path == path_str {
                return Ok(existing.clone());
            }
        }

        let id = Uuid::new_v4().to_string();
        let asset = MediaAsset {
            id: id.clone(),
            original_path: path_str.to_string(),
            file_name,
            media_type,
            duration_seconds: default_duration,
            width: if ext == "png" || ext == "jpg" || ext == "jpeg" || ext == "webp" { Some(1920) } else { None },
            height: if ext == "png" || ext == "jpg" || ext == "jpeg" || ext == "webp" { Some(1080) } else { None },
            has_audio,
            file_size_bytes,
        };

        self.media_pool.insert(id, asset.clone());
        Ok(asset)
    }

    pub fn update_settings(&mut self, width: u32, height: u32, fps: f64) {
        if width > 0 {
            self.width = width;
        }
        if height > 0 {
            self.height = height;
        }
        if fps > 0.0 {
            self.fps = fps;
        }
    }

    pub fn update_media_metadata(
        &mut self,
        media_id: &str,
        duration: f64,
        width: Option<u32>,
        height: Option<u32>,
        has_audio: bool,
    ) -> Result<(), String> {
        if let Some(asset) = self.media_pool.get_mut(media_id) {
            if duration > 0.0 {
                asset.duration_seconds = duration;
            }
            if width.is_some() {
                asset.width = width;
            }
            if height.is_some() {
                asset.height = height;
            }
            asset.has_audio = has_audio;
            Ok(())
        } else {
            Err("Media not found".to_string())
        }
    }

    pub fn add_clip_to_track(
        &mut self,
        track_id: &str,
        media_id: &str,
        timeline_in: f64,
        custom_duration: Option<f64>,
    ) -> Result<Clip, String> {
        let media = self
            .media_pool
            .get(media_id)
            .ok_or_else(|| format!("Media with id {} not found", media_id))?
            .clone();

        let track = self
            .find_track_mut(track_id)
            .ok_or_else(|| format!("Track with id {} not found", track_id))?;

        // Validate track type
        match (track.track_type, &media.media_type) {
            (TrackType::Video, MediaType::Audio) => {
                return Err("Cannot place audio clip on a video track".to_string());
            }
            (TrackType::Audio, MediaType::Video) => {
                return Err("Cannot place video clip on an audio track. Separate audio first.".to_string());
            }
            (TrackType::Audio, MediaType::Image) => {
                return Err("Cannot place image clip on an audio track".to_string());
            }
            (TrackType::Audio, MediaType::Adjustment) => {
                return Err("Cannot place adjustment layer on an audio track".to_string());
            }
            _ => {}
        }

        let duration = custom_duration.unwrap_or(media.duration_seconds).max(0.1);
        let clip_id = Uuid::new_v4().to_string();

        let clip = Clip {
            id: clip_id,
            media_id: media_id.to_string(),
            track_id: track_id.to_string(),
            timeline_in: timeline_in.max(0.0),
            timeline_out: (timeline_in + duration).max(0.1),
            source_in: 0.0,
            source_out: duration,
            enabled: true,
            volume: 1.0,
            speed: 1.0,
            linked_clip_id: None,
            assigned_audio_track_id: None,
            scale: 1.0,
            rotation: 0.0,
            anchor_x: 0.5,
            anchor_y: 0.5,
            keyframes: Vec::new(),
            is_adjustment: media.media_type == MediaType::Adjustment,
        };

        track.clips.push(clip.clone());
        self.resolve_track_overlaps(track_id, &clip.id);
        self.resolve_all_audio_overlaps();

        Ok(clip)
    }

    pub fn cut_clip(&mut self, clip_id: &str, split_time: f64) -> Result<(Clip, Clip), String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(pos) = track.clips.iter().position(|c| c.id == clip_id) {
                let clip = &track.clips[pos];
                if split_time <= clip.timeline_in || split_time >= clip.timeline_out {
                    return Err(format!(
                        "Split time {:.2}s is outside clip boundaries [{:.2}s - {:.2}s]",
                        split_time, clip.timeline_in, clip.timeline_out
                    ));
                }

                let original_timeline_out = clip.timeline_out;
                let original_source_out = clip.source_out;
                let split_offset = (split_time - clip.timeline_in) * clip.speed;

                let mut clip_a = clip.clone();
                clip_a.timeline_out = split_time;
                clip_a.source_out = clip.source_in + split_offset;
                clip_a.keyframes.retain(|k| k.time < split_time);

                let clip_b_id = Uuid::new_v4().to_string();
                let clip_b = Clip {
                    id: clip_b_id,
                    media_id: clip.media_id.clone(),
                    track_id: track.id.clone(),
                    timeline_in: split_time,
                    timeline_out: original_timeline_out,
                    source_in: clip_a.source_out,
                    source_out: original_source_out,
                    enabled: clip.enabled,
                    volume: clip.volume,
                    speed: clip.speed,
                    linked_clip_id: None,
                    assigned_audio_track_id: clip.assigned_audio_track_id.clone(),
                    scale: clip.scale,
                    rotation: clip.rotation,
                    anchor_x: clip.anchor_x,
                    anchor_y: clip.anchor_y,
                    keyframes: clip.keyframes.iter().filter(|k| k.time >= split_time).cloned().collect(),
                    is_adjustment: clip.is_adjustment,
                };

                track.clips[pos] = clip_a.clone();
                track.clips.insert(pos + 1, clip_b.clone());

                return Ok((clip_a, clip_b));
            }
        }

        Err(format!("Clip with id {} not found", clip_id))
    }

    pub fn trim_clip(
        &mut self,
        clip_id: &str,
        timeline_in: f64,
        _timeline_out: f64,
        source_in: f64,
        source_out: f64,
    ) -> Result<(), String> {
        let (media_id, track_id) = {
            let mut found = None;
            for track in self.timeline.video_tracks.iter().chain(self.timeline.audio_tracks.iter()) {
                if let Some(c) = track.clips.iter().find(|c| c.id == clip_id) {
                    found = Some((c.media_id.clone(), track.id.clone()));
                    break;
                }
            }
            found.ok_or_else(|| format!("Clip with id {} not found", clip_id))?
        };

        let media = self.media_pool.get(&media_id);
        let max_duration = media.map(|m| m.duration_seconds).unwrap_or(36000.0);
        let is_unbounded_duration = matches!(media.map(|m| &m.media_type), Some(MediaType::Image | MediaType::Adjustment));

        // Enforce boundary checks so cropped media cannot extend beyond original file frames
        let bounded_source_in = source_in.max(0.0);
        let bounded_source_out = if is_unbounded_duration {
            source_out.max(bounded_source_in + 0.1)
        } else {
            source_out.min(max_duration).max(bounded_source_in + 0.05)
        };

        let bounded_timeline_in = timeline_in.max(0.0);
        let duration = (bounded_source_out - bounded_source_in).max(0.05);
        let bounded_timeline_out = (bounded_timeline_in + duration).max(bounded_timeline_in + 0.05);

        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                clip.timeline_in = bounded_timeline_in;
                clip.timeline_out = bounded_timeline_out;
                clip.source_in = bounded_source_in;
                clip.source_out = bounded_source_out;
                break;
            }
        }

        self.resolve_track_overlaps(&track_id, clip_id);
        self.resolve_all_audio_overlaps();
        Ok(())
    }

    pub fn resolve_interval_overlap_on_track(
        &mut self,
        track_id: &str,
        t_start: f64,
        t_end: f64,
        exclude_clip_id: Option<&str>,
    ) {
        let track = match self.find_track_mut(track_id) {
            Some(t) => t,
            None => return,
        };

        let mut new_clips = Vec::new();

        for clip in &track.clips {
            if Some(clip.id.as_str()) == exclude_clip_id {
                new_clips.push(clip.clone());
                continue;
            }

            let c_start = clip.timeline_in;
            let c_end = clip.timeline_out;

            if c_end <= t_start + 0.001 || c_start >= t_end - 0.001 {
                // No overlap
                new_clips.push(clip.clone());
            } else if t_start <= c_start && c_end <= t_end {
                // Completely covered by the active interval -> remove!
                continue;
            } else if c_start < t_start && c_end > t_end {
                // Active interval is in the middle -> split into two
                let mut p1 = clip.clone();
                p1.id = Uuid::new_v4().to_string();
                p1.timeline_out = t_start;
                p1.source_out = clip.source_in + (t_start - c_start) * clip.speed;
                if p1.timeline_out > p1.timeline_in + 0.02 {
                    new_clips.push(p1);
                }

                let mut p2 = clip.clone();
                p2.id = Uuid::new_v4().to_string();
                p2.timeline_in = t_end;
                p2.source_in = clip.source_in + (t_end - c_start) * clip.speed;
                if p2.timeline_out > p2.timeline_in + 0.02 {
                    new_clips.push(p2);
                }
            } else if c_start < t_start && c_end <= t_end {
                // Overlapped on the right end -> trim end to t_start
                let mut trimmed = clip.clone();
                trimmed.timeline_out = t_start;
                trimmed.source_out = clip.source_in + (t_start - c_start) * clip.speed;
                if trimmed.timeline_out > trimmed.timeline_in + 0.02 {
                    new_clips.push(trimmed);
                }
            } else if c_start >= t_start && c_end > t_end {
                // Overlapped on the left end -> trim start to t_end
                let mut trimmed = clip.clone();
                trimmed.timeline_in = t_end;
                trimmed.source_in = clip.source_in + (t_end - c_start) * clip.speed;
                if trimmed.timeline_out > trimmed.timeline_in + 0.02 {
                    new_clips.push(trimmed);
                }
            }
        }

        new_clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));
        track.clips = new_clips;
    }

    pub fn resolve_track_overlaps(&mut self, track_id: &str, active_clip_id: &str) {
        let (t_start, t_end) = {
            let track = match self.find_track(track_id) {
                Some(t) => t,
                None => return,
            };
            match track.clips.iter().find(|c| c.id == active_clip_id) {
                Some(c) => (c.timeline_in, c.timeline_out),
                None => return,
            }
        };

        self.resolve_interval_overlap_on_track(track_id, t_start, t_end, Some(active_clip_id));
    }

    pub fn resolve_all_audio_overlaps(&mut self) {
        let first_audio_id = match self.timeline.audio_tracks.first() {
            Some(t) => t.id.clone(),
            None => return,
        };

        // Collect all attached audio intervals (track_id, timeline_in, timeline_out)
        let mut attached_intervals = Vec::new();
        for vtrack in &self.timeline.video_tracks {
            for clip in &vtrack.clips {
                let has_audio = self
                    .media_pool
                    .get(&clip.media_id)
                    .map(|m| m.has_audio)
                    .unwrap_or(false);

                if has_audio && clip.linked_clip_id.is_none() {
                    let audio_track_id = clip
                        .assigned_audio_track_id
                        .clone()
                        .unwrap_or_else(|| first_audio_id.clone());
                    attached_intervals.push((audio_track_id, clip.timeline_in, clip.timeline_out));
                }
            }
        }

        // For each attached audio interval, cut out overlapping separated audio on the audio track
        for (audio_track_id, t_start, t_end) in attached_intervals {
            self.resolve_interval_overlap_on_track(&audio_track_id, t_start, t_end, None);
        }
    }

    pub fn move_clip(&mut self, clip_id: &str, target_track_id: &str, new_timeline_in: f64) -> Result<(), String> {
        let (clip, original_track_type) = {
            let mut found = None;
            for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
                if let Some(pos) = track.clips.iter().position(|c| c.id == clip_id) {
                    let c = track.clips.remove(pos);
                    found = Some((c, track.track_type));
                    break;
                }
            }
            found.ok_or_else(|| format!("Clip with id {} not found", clip_id))?
        };

        let target_track = self
            .find_track_mut(target_track_id)
            .ok_or_else(|| format!("Target track {} not found", target_track_id))?;

        if target_track.track_type != original_track_type {
            return Err("Cannot move clip between different track types (Video <-> Audio)".to_string());
        }

        let duration = clip.timeline_out - clip.timeline_in;
        let mut updated_clip = clip;
        updated_clip.track_id = target_track_id.to_string();
        updated_clip.timeline_in = new_timeline_in.max(0.0);
        updated_clip.timeline_out = updated_clip.timeline_in + duration;

        target_track.clips.push(updated_clip);
        self.resolve_track_overlaps(target_track_id, clip_id);
        self.resolve_all_audio_overlaps();

        Ok(())
    }

    pub fn delete_gap(&mut self, track_id: Option<&str>, gap_start: f64, gap_end: f64) -> Result<(), String> {
        let gap_duration = gap_end - gap_start;
        if gap_duration <= 0.01 {
            return Ok(());
        }

        if let Some(tid) = track_id {
            let is_audio = self.timeline.audio_tracks.iter().any(|t| t.id == tid);
            if is_audio {
                if let Some(track) = self.find_track_mut(tid) {
                    for clip in &mut track.clips {
                        if clip.timeline_in >= gap_end - 0.01 {
                            clip.timeline_in = (clip.timeline_in - gap_duration).max(gap_start);
                            clip.timeline_out -= gap_duration;
                        }
                    }
                    track.clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));
                }

                // Also shift video clips whose attached audio is on this audio track
                let first_audio_id = self.timeline.audio_tracks.first().map(|t| t.id.clone());
                for vtrack in &mut self.timeline.video_tracks {
                    for vclip in &mut vtrack.clips {
                        let has_audio = self.media_pool.get(&vclip.media_id).map(|m| m.has_audio).unwrap_or(false);
                        if has_audio && vclip.linked_clip_id.is_none() {
                            let assigned = vclip.assigned_audio_track_id.as_ref().or(first_audio_id.as_ref());
                            if assigned.map(|s| s.as_str()) == Some(tid) {
                                if vclip.timeline_in >= gap_end - 0.01 {
                                    vclip.timeline_in = (vclip.timeline_in - gap_duration).max(gap_start);
                                    vclip.timeline_out -= gap_duration;
                                }
                            }
                        }
                    }
                    vtrack.clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));
                }
            } else {
                if let Some(track) = self.find_track_mut(tid) {
                    for clip in &mut track.clips {
                        if clip.timeline_in >= gap_end - 0.01 {
                            clip.timeline_in = (clip.timeline_in - gap_duration).max(gap_start);
                            clip.timeline_out -= gap_duration;
                        }
                    }
                    track.clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));
                }
            }
        } else {
            for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
                for clip in &mut track.clips {
                    if clip.timeline_in >= gap_end - 0.01 {
                        clip.timeline_in = (clip.timeline_in - gap_duration).max(gap_start);
                        clip.timeline_out -= gap_duration;
                    }
                }
                track.clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));
            }
        }

        self.resolve_all_audio_overlaps();
        Ok(())
    }

    pub fn delete_clip(&mut self, clip_id: &str) -> Result<Clip, String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(pos) = track.clips.iter().position(|c| c.id == clip_id) {
                return Ok(track.clips.remove(pos));
            }
        }
        Err(format!("Clip with id {} not found", clip_id))
    }

    pub fn remove_media_asset(&mut self, media_id: &str) -> Result<(), String> {
        if !self.media_pool.contains_key(media_id) {
            return Err(format!("Media with id {} not found", media_id));
        }

        let mut clips_to_delete = Vec::new();
        for track in self.timeline.video_tracks.iter().chain(self.timeline.audio_tracks.iter()) {
            for clip in &track.clips {
                if clip.media_id == media_id {
                    clips_to_delete.push(clip.id.clone());
                }
            }
        }

        for id in clips_to_delete {
            let _ = self.delete_clip(&id);
        }

        self.media_pool.remove(media_id);
        Ok(())
    }

    pub fn duplicate_clip(&mut self, clip_id: &str) -> Result<Clip, String> {
        let (source_clip, track_id) = {
            let mut found = None;
            for track in self.timeline.video_tracks.iter().chain(self.timeline.audio_tracks.iter()) {
                if let Some(c) = track.clips.iter().find(|c| c.id == clip_id) {
                    found = Some((c.clone(), track.id.clone()));
                    break;
                }
            }
            found.ok_or_else(|| format!("Clip with id {} not found", clip_id))?
        };

        let duration = source_clip.timeline_out - source_clip.timeline_in;
        let new_t_in = source_clip.timeline_out;
        let new_t_out = new_t_in + duration;

        let time_delta = new_t_in - source_clip.timeline_in;
        let new_keyframes = source_clip
            .keyframes
            .iter()
            .map(|k| {
                let mut k_copy = k.clone();
                k_copy.id = Uuid::new_v4().to_string();
                k_copy.time += time_delta;
                k_copy
            })
            .collect();

        let new_clip = Clip {
            id: Uuid::new_v4().to_string(),
            media_id: source_clip.media_id,
            track_id: track_id.clone(),
            timeline_in: new_t_in,
            timeline_out: new_t_out,
            source_in: source_clip.source_in,
            source_out: source_clip.source_out,
            enabled: source_clip.enabled,
            volume: source_clip.volume,
            speed: source_clip.speed,
            linked_clip_id: None,
            assigned_audio_track_id: source_clip.assigned_audio_track_id.clone(),
            scale: source_clip.scale,
            rotation: source_clip.rotation,
            anchor_x: source_clip.anchor_x,
            anchor_y: source_clip.anchor_y,
            keyframes: new_keyframes,
            is_adjustment: source_clip.is_adjustment,
        };

        let track = self.find_track_mut(&track_id).ok_or("Track not found")?;
        track.clips.push(new_clip.clone());
        self.resolve_track_overlaps(&track_id, &new_clip.id);
        self.resolve_all_audio_overlaps();

        Ok(new_clip)
    }

    pub fn ripple_delete_clip(&mut self, clip_id: &str) -> Result<(), String> {
        let (track_id, t_in, t_out) = {
            let mut found = None;
            for track in self.timeline.video_tracks.iter().chain(self.timeline.audio_tracks.iter()) {
                if let Some(c) = track.clips.iter().find(|c| c.id == clip_id) {
                    found = Some((track.id.clone(), c.timeline_in, c.timeline_out));
                    break;
                }
            }
            found.ok_or_else(|| format!("Clip {} not found", clip_id))?
        };

        self.delete_clip(clip_id)?;

        let gap_duration = t_out - t_in;
        if gap_duration > 0.001 {
            if let Some(track) = self.find_track_mut(&track_id) {
                for clip in &mut track.clips {
                    if clip.timeline_in >= t_in - 0.001 {
                        clip.timeline_in = (clip.timeline_in - gap_duration).max(0.0);
                        clip.timeline_out -= gap_duration;
                    }
                }
                track.clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));
            }
        }
        Ok(())
    }

    pub fn ripple_delete_clips(&mut self, clip_ids: &[String]) -> Result<(), String> {
        let mut clips_info = Vec::new();
        for id in clip_ids {
            for track in self.timeline.video_tracks.iter().chain(self.timeline.audio_tracks.iter()) {
                if let Some(c) = track.clips.iter().find(|c| c.id == *id) {
                    clips_info.push((c.id.clone(), c.timeline_in));
                    break;
                }
            }
        }
        clips_info.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        for (id, _) in clips_info {
            let _ = self.ripple_delete_clip(&id);
        }
        Ok(())
    }

    pub fn separate_audio(&mut self, clip_id: &str) -> Result<Clip, String> {
        // Find video clip
        let (video_clip, media) = {
            let mut found = None;
            for track in &self.timeline.video_tracks {
                if let Some(c) = track.clips.iter().find(|c| c.id == clip_id) {
                    let m = self.media_pool.get(&c.media_id).cloned();
                    found = Some((c.clone(), m));
                    break;
                }
            }
            found.ok_or_else(|| format!("Video clip with id {} not found", clip_id))?
        };

        let media = media.ok_or_else(|| "Source media not found".to_string())?;
        if !media.has_audio {
            return Err("Selected clip has no audio stream to separate".to_string());
        }

        // Find or create an audio track
        let audio_track_id = if let Some(first_audio) = self.timeline.audio_tracks.first() {
            first_audio.id.clone()
        } else {
            let new_track = self.add_track(TrackType::Audio, Some("A1 (Separated Audio)".to_string()));
            new_track.id
        };

        let audio_clip_id = Uuid::new_v4().to_string();
        let audio_clip = Clip {
            id: audio_clip_id.clone(),
            media_id: video_clip.media_id.clone(),
            track_id: audio_track_id.clone(),
            timeline_in: video_clip.timeline_in,
            timeline_out: video_clip.timeline_out,
            source_in: video_clip.source_in,
            source_out: video_clip.source_out,
            enabled: true,
            volume: video_clip.volume,
            speed: video_clip.speed,
            linked_clip_id: Some(video_clip.id.clone()),
            assigned_audio_track_id: None,
            scale: 1.0,
            rotation: 0.0,
            anchor_x: 0.5,
            anchor_y: 0.5,
            keyframes: Vec::new(),
            is_adjustment: false,
        };

        // Update video clip linked ID
        if let Some(v_track) = self.timeline.video_tracks.iter_mut().find(|t| t.id == video_clip.track_id) {
            if let Some(vc) = v_track.clips.iter_mut().find(|c| c.id == video_clip.id) {
                vc.linked_clip_id = Some(audio_clip_id);
            }
        }

        // Add audio clip to audio track
        let target_audio_track = self.find_track_mut(&audio_track_id).unwrap();
        target_audio_track.clips.push(audio_clip.clone());
        target_audio_track.clips.sort_by(|a, b| a.timeline_in.partial_cmp(&b.timeline_in).unwrap_or(std::cmp::Ordering::Equal));

        Ok(audio_clip)
    }

    pub fn set_clip_volume(&mut self, clip_id: &str, volume: f32) -> Result<(), String> {
        let clamped = volume.clamp(0.0, 2.0);
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                clip.volume = clamped;
                return Ok(());
            }
        }
        Err(format!("Clip {} not found", clip_id))
    }

    pub fn set_clip_enabled(&mut self, clip_id: &str, enabled: bool) -> Result<(), String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                clip.enabled = enabled;
                return Ok(());
            }
        }
        Err(format!("Clip {} not found", clip_id))
    }

    pub fn set_clip_transform(
        &mut self,
        clip_id: &str,
        scale: Option<f64>,
        rotation: Option<f64>,
        anchor_x: Option<f64>,
        anchor_y: Option<f64>,
    ) -> Result<Clip, String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                if let Some(s) = scale {
                    clip.scale = s.clamp(0.01, 20.0);
                }
                if let Some(r) = rotation {
                    clip.rotation = r;
                }
                if let Some(ax) = anchor_x {
                    clip.anchor_x = ax.clamp(0.0, 1.0);
                }
                if let Some(ay) = anchor_y {
                    clip.anchor_y = ay.clamp(0.0, 1.0);
                }
                return Ok(clip.clone());
            }
        }
        Err(format!("Clip {} not found", clip_id))
    }

    pub fn add_or_update_keyframe(
        &mut self,
        clip_id: &str,
        property: &str,
        time: f64,
        value: f64,
    ) -> Result<Keyframe, String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                if let Some(kf) = clip.keyframes.iter_mut().find(|k| (k.time - time).abs() < 0.033 && k.property == property) {
                    kf.time = time;
                    kf.value = value;
                    return Ok(kf.clone());
                } else {
                    let kf = Keyframe {
                        id: Uuid::new_v4().to_string(),
                        property: property.to_string(),
                        time,
                        value,
                    };
                    clip.keyframes.push(kf.clone());
                    clip.keyframes.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
                    return Ok(kf);
                }
            }
        }
        Err(format!("Clip {} not found", clip_id))
    }

    pub fn clear_property_keyframes(&mut self, clip_id: &str, property: &str) -> Result<(), String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                clip.keyframes.retain(|k| k.property != property);
                return Ok(());
            }
        }
        Err(format!("Clip {} not found", clip_id))
    }

    pub fn delete_keyframe(&mut self, clip_id: &str, keyframe_id: &str) -> Result<(), String> {
        for track in self.timeline.video_tracks.iter_mut().chain(self.timeline.audio_tracks.iter_mut()) {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                let initial_len = clip.keyframes.len();
                clip.keyframes.retain(|k| k.id != keyframe_id);
                if clip.keyframes.len() < initial_len {
                    return Ok(());
                } else {
                    return Err(format!("Keyframe {} not found", keyframe_id));
                }
            }
        }
        Err(format!("Clip {} not found", clip_id))
    }

    pub fn ensure_adjustment_layer_asset(&mut self) -> MediaAsset {
        let media_id = "adjustment-layer-asset".to_string();
        if let Some(existing) = self.media_pool.get_mut(&media_id) {
            // Fix legacy 3600.0s default if present
            if (existing.duration_seconds - 3600.0).abs() < 1e-4 {
                existing.duration_seconds = 5.0;
            }
            return existing.clone();
        }
        let asset = MediaAsset {
            id: media_id.clone(),
            original_path: "".to_string(),
            file_name: "Adjustment Layer".to_string(),
            media_type: MediaType::Adjustment,
            duration_seconds: 5.0,
            width: Some(self.width),
            height: Some(self.height),
            has_audio: false,
            file_size_bytes: 0,
        };
        self.media_pool.insert(media_id, asset.clone());
        asset
    }

    pub fn add_adjustment_layer(
        &mut self,
        track_id: Option<String>,
        timeline_in: f64,
        duration: f64,
    ) -> Result<Clip, String> {
        let v_track_id = match track_id {
            Some(tid) => tid,
            None => {
                if let Some(first_v) = self.timeline.video_tracks.first() {
                    first_v.id.clone()
                } else {
                    let new_t = self.add_track(TrackType::Video, Some("V1".to_string()));
                    new_t.id
                }
            }
        };

        let asset = self.ensure_adjustment_layer_asset();
        let media_id = asset.id;

        let dur = duration.max(0.5);
        let clip_id = Uuid::new_v4().to_string();
        let clip = Clip {
            id: clip_id.clone(),
            media_id,
            track_id: v_track_id.clone(),
            timeline_in: timeline_in.max(0.0),
            timeline_out: (timeline_in + dur).max(0.1),
            source_in: 0.0,
            source_out: dur,
            enabled: true,
            volume: 1.0,
            speed: 1.0,
            linked_clip_id: None,
            assigned_audio_track_id: None,
            scale: 1.0,
            rotation: 0.0,
            anchor_x: 0.5,
            anchor_y: 0.5,
            keyframes: Vec::new(),
            is_adjustment: true,
        };

        let track = self.find_track_mut(&v_track_id).ok_or("Track not found")?;
        track.clips.push(clip.clone());
        self.resolve_track_overlaps(&v_track_id, &clip_id);
        Ok(clip)
    }

    pub fn set_track_visibility(&mut self, track_id: &str, visible: bool) -> Result<(), String> {
        let track = self
            .find_track_mut(track_id)
            .ok_or_else(|| format!("Track {} not found", track_id))?;
        track.visible = visible;
        Ok(())
    }

    pub fn set_track_mute(&mut self, track_id: &str, muted: bool) -> Result<(), String> {
        let track = self
            .find_track_mut(track_id)
            .ok_or_else(|| format!("Track {} not found", track_id))?;
        track.muted = muted;
        Ok(())
    }

    pub fn set_track_volume(&mut self, track_id: &str, volume: f32) -> Result<(), String> {
        let clamped = volume.clamp(0.0, 2.0);
        let track = self
            .find_track_mut(track_id)
            .ok_or_else(|| format!("Track {} not found", track_id))?;
        track.volume = clamped;
        Ok(())
    }

    pub fn recalculate_track_prefixes(&mut self) {
        let v_len = self.timeline.video_tracks.len();
        for (i, track) in self.timeline.video_tracks.iter_mut().enumerate() {
            let prefix = format!("V{}", v_len - i);
            let custom = Self::extract_custom_track_name(&track.name);
            track.name = if custom.is_empty() {
                prefix
            } else {
                format!("{}: {}", prefix, custom)
            };
        }

        for (j, track) in self.timeline.audio_tracks.iter_mut().enumerate() {
            let prefix = format!("A{}", j + 1);
            let custom = Self::extract_custom_track_name(&track.name);
            track.name = if custom.is_empty() {
                prefix
            } else {
                format!("{}: {}", prefix, custom)
            };
        }
    }

    pub fn extract_custom_track_name(name: &str) -> String {
        let trimmed = name.trim();
        if let Some(pos) = trimmed.find(':') {
            trimmed[pos + 1..].trim().to_string()
        } else if trimmed.starts_with('V') || trimmed.starts_with('A') {
            let rest = &trimmed[1..];
            let digit_count = rest.chars().take_while(|c| c.is_ascii_digit()).count();
            if digit_count > 0 {
                let remainder = rest[digit_count..].trim();
                if remainder.starts_with('(') && remainder.ends_with(')') {
                    remainder[1..remainder.len() - 1].trim().to_string()
                } else if remainder.starts_with('-') || remainder.starts_with(':') {
                    remainder[1..].trim().to_string()
                } else {
                    remainder.to_string()
                }
            } else {
                trimmed.to_string()
            }
        } else {
            trimmed.to_string()
        }
    }

    pub fn rename_track(&mut self, track_id: &str, new_name: &str) -> Result<Track, String> {
        let clean = Self::extract_custom_track_name(new_name);
        {
            let track = self
                .find_track_mut(track_id)
                .ok_or_else(|| format!("Track {} not found", track_id))?;
            track.name = clean;
        }
        self.recalculate_track_prefixes();
        let track = self
            .find_track(track_id)
            .ok_or_else(|| format!("Track {} not found", track_id))?
            .clone();
        Ok(track)
    }

    pub fn restore_clip_audio(&mut self, clip_id: &str) -> Result<Clip, String> {
        let mut restored = None;
        for track in &mut self.timeline.video_tracks {
            if let Some(c) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                c.linked_clip_id = None;
                restored = Some(c.clone());
                break;
            }
        }
        if let Some(c) = restored {
            self.resolve_all_audio_overlaps();
            Ok(c)
        } else {
            Err(format!("Video clip {} not found", clip_id))
        }
    }

    pub fn set_clip_assigned_audio_track(&mut self, clip_id: &str, track_id: &str) -> Result<(), String> {
        if !self.timeline.audio_tracks.iter().any(|t| t.id == track_id) {
            return Err(format!("Audio track {} not found", track_id));
        }

        let mut found = false;
        for track in &mut self.timeline.video_tracks {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                clip.assigned_audio_track_id = Some(track_id.to_string());
                found = true;
                break;
            }
        }

        if !found {
            return Err(format!("Video clip {} not found", clip_id));
        }

        self.resolve_all_audio_overlaps();
        Ok(())
    }

    pub fn add_track(&mut self, track_type: TrackType, name: Option<String>) -> Track {
        let id = Uuid::new_v4().to_string();
        let custom_name = name.map(|n| Self::extract_custom_track_name(&n)).unwrap_or_default();

        let track = Track {
            id: id.clone(),
            name: custom_name,
            track_type,
            visible: true,
            muted: false,
            volume: 1.0,
            locked: false,
            clips: Vec::new(),
        };

        match track_type {
            TrackType::Video => self.timeline.video_tracks.insert(0, track), // Insert on top
            TrackType::Audio => self.timeline.audio_tracks.push(track),
        }

        self.recalculate_track_prefixes();
        self.find_track(&id).cloned().unwrap()
    }

    pub fn delete_track(&mut self, track_id: &str) -> Result<(), String> {
        let res = if let Some(pos) = self.timeline.video_tracks.iter().position(|t| t.id == track_id) {
            self.timeline.video_tracks.remove(pos);
            Ok(())
        } else if let Some(pos) = self.timeline.audio_tracks.iter().position(|t| t.id == track_id) {
            self.timeline.audio_tracks.remove(pos);
            Ok(())
        } else {
            Err(format!("Track {} not found", track_id))
        };

        if res.is_ok() {
            self.recalculate_track_prefixes();
        }
        res
    }

    pub fn find_track(&self, track_id: &str) -> Option<&Track> {
        self.timeline
            .video_tracks
            .iter()
            .chain(self.timeline.audio_tracks.iter())
            .find(|t| t.id == track_id)
    }

    fn find_track_mut(&mut self, track_id: &str) -> Option<&mut Track> {
        self.timeline
            .video_tracks
            .iter_mut()
            .chain(self.timeline.audio_tracks.iter_mut())
            .find(|t| t.id == track_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_test_project() -> (Project, String, String) {
        let mut proj = Project::new("Test Project");
        let media_id = Uuid::new_v4().to_string();
        let asset = MediaAsset {
            id: media_id.clone(),
            original_path: "C:/dummy/video.mp4".to_string(),
            file_name: "video.mp4".to_string(),
            media_type: MediaType::Video,
            duration_seconds: 12.0,
            width: Some(1920),
            height: Some(1080),
            has_audio: true,
            file_size_bytes: 1048576,
        };
        proj.media_pool.insert(media_id.clone(), asset);
        let track_id = proj.timeline.video_tracks[1].id.clone(); // V1
        (proj, media_id, track_id)
    }

    #[test]
    fn test_add_clip_to_track() {
        let (mut proj, media_id, track_id) = create_test_project();
        let clip = proj.add_clip_to_track(&track_id, &media_id, 2.0, Some(5.0)).unwrap();
        assert_eq!(clip.timeline_in, 2.0);
        assert_eq!(clip.timeline_out, 7.0);
        assert_eq!(clip.source_in, 0.0);
        assert_eq!(clip.source_out, 5.0);
    }

    #[test]
    fn test_cut_clip() {
        let (mut proj, media_id, track_id) = create_test_project();
        let clip = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(10.0)).unwrap();
        
        let (clip_a, clip_b) = proj.cut_clip(&clip.id, 4.0).unwrap();
        assert_eq!(clip_a.timeline_in, 0.0);
        assert_eq!(clip_a.timeline_out, 4.0);
        assert_eq!(clip_a.source_in, 0.0);
        assert_eq!(clip_a.source_out, 4.0);

        assert_eq!(clip_b.timeline_in, 4.0);
        assert_eq!(clip_b.timeline_out, 10.0);
        assert_eq!(clip_b.source_in, 4.0);
        assert_eq!(clip_b.source_out, 10.0);
    }

    #[test]
    fn test_trim_clip() {
        let (mut proj, media_id, track_id) = create_test_project();
        let clip = proj.add_clip_to_track(&track_id, &media_id, 1.0, Some(8.0)).unwrap();

        proj.trim_clip(&clip.id, 2.0, 7.0, 1.0, 6.0).unwrap();
        let target_track = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap();
        let trimmed = target_track.clips.iter().find(|c| c.id == clip.id).unwrap();

        assert_eq!(trimmed.timeline_in, 2.0);
        assert_eq!(trimmed.timeline_out, 7.0);
        assert_eq!(trimmed.source_in, 1.0);
        assert_eq!(trimmed.source_out, 6.0);
    }

    #[test]
    fn test_separate_audio() {
        let (mut proj, media_id, track_id) = create_test_project();
        let clip = proj.add_clip_to_track(&track_id, &media_id, 3.0, Some(6.0)).unwrap();

        let audio_clip = proj.separate_audio(&clip.id).unwrap();
        assert_eq!(audio_clip.timeline_in, 3.0);
        assert_eq!(audio_clip.timeline_out, 9.0);
        assert_eq!(audio_clip.linked_clip_id, Some(clip.id));
    }

    #[test]
    fn test_track_visibility_and_mute() {
        let (mut proj, _, track_id) = create_test_project();
        proj.set_track_visibility(&track_id, false).unwrap();
        assert_eq!(proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap().visible, false);

        let audio_track_id = proj.timeline.audio_tracks[0].id.clone();
        proj.set_track_mute(&audio_track_id, true).unwrap();
        assert_eq!(proj.timeline.audio_tracks.iter().find(|t| t.id == audio_track_id).unwrap().muted, true);
    }

    #[test]
    fn test_clip_volume() {
        let (mut proj, media_id, track_id) = create_test_project();
        let clip = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(5.0)).unwrap();
        proj.set_clip_volume(&clip.id, 1.5).unwrap();
        let updated = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap().clips.iter().find(|c| c.id == clip.id).unwrap();
        assert_eq!(updated.volume, 1.5);
    }

    #[test]
    fn test_resolve_track_overlaps() {
        let (mut proj, media_id, track_id) = create_test_project();
        // Add initial clip [0.0 - 10.0]
        let _clip1 = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(10.0)).unwrap();
        
        // Add overlapping clip [3.0 - 6.0] in the middle
        let _clip2 = proj.add_clip_to_track(&track_id, &media_id, 3.0, Some(3.0)).unwrap();

        let track = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap();
        // Expect 3 clips: [0.0 - 3.0], [3.0 - 6.0], [6.0 - 10.0]
        assert_eq!(track.clips.len(), 3);
        assert_eq!(track.clips[0].timeline_in, 0.0);
        assert_eq!(track.clips[0].timeline_out, 3.0);
        assert_eq!(track.clips[1].timeline_in, 3.0);
        assert_eq!(track.clips[1].timeline_out, 6.0);
        assert_eq!(track.clips[2].timeline_in, 6.0);
        assert_eq!(track.clips[2].timeline_out, 10.0);
    }

    #[test]
    fn test_delete_gap() {
        let (mut proj, media_id, track_id) = create_test_project();
        let _c1 = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(3.0)).unwrap();
        let _c2 = proj.add_clip_to_track(&track_id, &media_id, 6.0, Some(4.0)).unwrap(); // gap between 3.0 and 6.0

        proj.delete_gap(Some(&track_id), 3.0, 6.0).unwrap();
        let track = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap();
        assert_eq!(track.clips[0].timeline_in, 0.0);
        assert_eq!(track.clips[0].timeline_out, 3.0);
        assert_eq!(track.clips[1].timeline_in, 3.0);
        assert_eq!(track.clips[1].timeline_out, 7.0);
    }

    #[test]
    fn test_ripple_delete_clip() {
        let (mut proj, media_id, track_id) = create_test_project();
        let c1 = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(3.0)).unwrap();
        let _c2 = proj.add_clip_to_track(&track_id, &media_id, 3.0, Some(4.0)).unwrap(); // [3.0 - 7.0]

        // Ripple delete c1: c2 should shift from [3.0 - 7.0] to [0.0 - 4.0]
        proj.ripple_delete_clip(&c1.id).unwrap();
        let track = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap();
        assert_eq!(track.clips.len(), 1);
        assert_eq!(track.clips[0].timeline_in, 0.0);
        assert_eq!(track.clips[0].timeline_out, 4.0);
    }

    #[test]
    fn test_duplicate_clip() {
        let (mut proj, media_id, track_id) = create_test_project();
        let c1 = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(3.0)).unwrap();
        let c2 = proj.duplicate_clip(&c1.id).unwrap();
        assert_eq!(c2.timeline_in, 3.0);
        assert_eq!(c2.timeline_out, 6.0);
        let track = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap();
        assert_eq!(track.clips.len(), 2);
    }

    #[test]
    fn test_remove_media_asset() {
        let (mut proj, media_id, track_id) = create_test_project();
        let _c1 = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(3.0)).unwrap();
        assert_eq!(proj.media_pool.contains_key(&media_id), true);

        proj.remove_media_asset(&media_id).unwrap();
        assert_eq!(proj.media_pool.contains_key(&media_id), false);
        let track = proj.timeline.video_tracks.iter().find(|t| t.id == track_id).unwrap();
        assert_eq!(track.clips.len(), 0);
    }

    #[test]
    fn test_rename_track_and_recalculate_prefixes() {
        let mut proj = Project::new("Prefix Test");
        // video_tracks has 2 tracks: V2, V1
        assert!(proj.timeline.video_tracks[0].name.starts_with("V2"));
        assert!(proj.timeline.video_tracks[1].name.starts_with("V1"));

        let v1_id = proj.timeline.video_tracks[1].id.clone();
        proj.rename_track(&v1_id, "Main Camera").unwrap();
        let updated = proj.find_track(&v1_id).unwrap();
        assert_eq!(updated.name, "V1: Main Camera");

        // Add a new video track on top
        let new_track = proj.add_track(TrackType::Video, Some("Overlay FX".to_string()));
        assert_eq!(new_track.name, "V3: Overlay FX");
        // Check V1 is still V1
        let v1_updated = proj.find_track(&v1_id).unwrap();
        assert_eq!(v1_updated.name, "V1: Main Camera");
    }

    #[test]
    fn test_restore_clip_audio() {
        let (mut proj, media_id, track_id) = create_test_project();
        let clip = proj.add_clip_to_track(&track_id, &media_id, 0.0, Some(5.0)).unwrap();
        let audio_clip = proj.separate_audio(&clip.id).unwrap();
        
        let track = proj.find_track(&track_id).unwrap();
        let video_clip = track.clips.iter().find(|c| c.id == clip.id).unwrap();
        assert_eq!(video_clip.linked_clip_id, Some(audio_clip.id));

        proj.restore_clip_audio(&clip.id).unwrap();
        let track_after = proj.find_track(&track_id).unwrap();
        let restored = track_after.clips.iter().find(|c| c.id == clip.id).unwrap();
        assert_eq!(restored.linked_clip_id, None);
    }

    #[test]
    fn test_attached_audio_cuts_separated_audio() {
        let (mut proj, media_id, v_track_id) = create_test_project();
        let a_track_id = proj.timeline.audio_tracks[0].id.clone();

        // 1. Add separated audio clip on A1 from [3.0 to 10.0]
        let audio_clip = Clip {
            id: Uuid::new_v4().to_string(),
            media_id: media_id.clone(),
            track_id: a_track_id.clone(),
            timeline_in: 3.0,
            timeline_out: 10.0,
            source_in: 0.0,
            source_out: 7.0,
            enabled: true,
            volume: 1.0,
            speed: 1.0,
            linked_clip_id: Some("dummy-v-id".to_string()),
            assigned_audio_track_id: None,
            scale: 1.0,
            rotation: 0.0,
            anchor_x: 0.5,
            anchor_y: 0.5,
            keyframes: Vec::new(),
            is_adjustment: false,
        };
        proj.find_track_mut(&a_track_id).unwrap().clips.push(audio_clip);

        // 2. Add video clip on V1 from [4.0 to 7.0] whose attached audio is assigned to A1
        let vclip = proj.add_clip_to_track(&v_track_id, &media_id, 4.0, Some(3.0)).unwrap();
        assert_eq!(vclip.timeline_in, 4.0);
        assert_eq!(vclip.timeline_out, 7.0);

        // The separated audio on A1 should be cut around [4.0, 7.0]:
        // Expect part 1 [3.0 - 4.0] and part 2 [7.0 - 10.0]
        let a_track = proj.find_track(&a_track_id).unwrap();
        assert_eq!(a_track.clips.len(), 2);
        assert_eq!(a_track.clips[0].timeline_in, 3.0);
        assert_eq!(a_track.clips[0].timeline_out, 4.0);
        assert_eq!(a_track.clips[1].timeline_in, 7.0);
        assert_eq!(a_track.clips[1].timeline_out, 10.0);
    }

    #[test]
    fn test_marker_crud() {
        let (mut proj, _, _) = create_test_project();
        assert_eq!(proj.markers.len(), 0);

        // Add markers
        let m1 = proj.add_marker(5.5, Some("Intro".to_string()), Some("#38bdf8".to_string()));
        let m2 = proj.add_marker(2.0, Some("Start".to_string()), None);
        assert_eq!(proj.markers.len(), 2);
        // Should be sorted by time
        assert_eq!(proj.markers[0].time, 2.0);
        assert_eq!(proj.markers[1].time, 5.5);

        // Update marker
        let updated = proj.update_marker(&m1.id, Some(6.0), Some("Intro Edited".to_string()), Some("#f43f5e".to_string())).unwrap();
        assert_eq!(updated.time, 6.0);
        assert_eq!(updated.name, "Intro Edited");
        assert_eq!(updated.color, "#f43f5e");

        // Delete marker
        let deleted = proj.delete_marker(&m2.id);
        assert!(deleted);
        assert_eq!(proj.markers.len(), 1);

        // Clear markers
        proj.clear_markers();
        assert_eq!(proj.markers.len(), 0);
    }

    #[test]
    fn test_in_out_range_export_arguments() {
        use crate::exporter::Exporter;
        let (mut proj, media_id, v_track_id) = create_test_project();
        proj.add_clip_to_track(&v_track_id, &media_id, 0.0, Some(10.0)).unwrap();

        // 1. Export entire sequence: no output -ss after "-b:a", "192k"
        let args_full = Exporter::generate_ffmpeg_args(&proj, "output.mp4", None, None).unwrap();
        let ba_idx_full = args_full.iter().position(|r| r == "-b:a").unwrap();
        assert!(!args_full[ba_idx_full..].contains(&"-ss".to_string()));

        // 2. Export with In/Out range (e.g. 2.5s to 7.0s): has output -ss after "-b:a", "192k"
        let args_range = Exporter::generate_ffmpeg_args(&proj, "output.mp4", Some(2.5), Some(7.0)).unwrap();
        let ba_idx_range = args_range.iter().position(|r| r == "-b:a").unwrap();
        let ss_offset = args_range[ba_idx_range..].iter().position(|r| r == "-ss").expect("Should contain output -ss flag");
        let ss_idx = ba_idx_range + ss_offset;
        assert_eq!(args_range[ss_idx + 1], "2.500");

        let t_offset = args_range[ba_idx_range..].iter().position(|r| r == "-t").expect("Should contain output -t flag");
        let t_idx = ba_idx_range + t_offset;
        assert_eq!(args_range[t_idx + 1], "4.500"); // 7.0 - 2.5 = 4.5
    }

    #[test]
    fn test_adjustment_layer_and_keyframes() {
        let (mut proj, _, v_track_id) = create_test_project();
        
        // 1. Add adjustment layer on V track
        let adj_clip = proj.add_adjustment_layer(Some(v_track_id.clone()), 2.0, 5.0).unwrap();
        assert!(adj_clip.is_adjustment);
        assert_eq!(adj_clip.timeline_in, 2.0);
        assert_eq!(adj_clip.timeline_out, 7.0);

        // 2. Set transform on adjustment layer
        let updated = proj.set_clip_transform(&adj_clip.id, Some(1.5), Some(45.0), Some(0.5), Some(0.5)).unwrap();
        assert_eq!(updated.scale, 1.5);
        assert_eq!(updated.rotation, 45.0);

        // 3. Add keyframes independently per property
        let kf1 = proj.add_or_update_keyframe(&adj_clip.id, "scale", 2.0, 1.0).unwrap();
        let kf2 = proj.add_or_update_keyframe(&adj_clip.id, "scale", 4.0, 2.0).unwrap();
        let kf3 = proj.add_or_update_keyframe(&adj_clip.id, "rotation", 4.0, 90.0).unwrap();

        let track = proj.find_track(&v_track_id).unwrap();
        let clip_with_kf = track.clips.iter().find(|c| c.id == adj_clip.id).unwrap();
        assert_eq!(clip_with_kf.keyframes.len(), 3);
        assert_eq!(clip_with_kf.keyframes[0].property, "scale");
        assert_eq!(clip_with_kf.keyframes[0].time, 2.0);
        assert_eq!(clip_with_kf.keyframes[1].time, 4.0);

        // 4. Delete keyframe
        proj.delete_keyframe(&adj_clip.id, &kf1.id).unwrap();
        let track_after_del = proj.find_track(&v_track_id).unwrap();
        let clip_after_del = track_after_del.clips.iter().find(|c| c.id == adj_clip.id).unwrap();
        assert_eq!(clip_after_del.keyframes.len(), 2);
        assert_eq!(clip_after_del.keyframes[0].id, kf2.id);

        // 5. Clear property keyframes
        proj.clear_property_keyframes(&adj_clip.id, "scale").unwrap();
        let track_after_clear = proj.find_track(&v_track_id).unwrap();
        let clip_after_clear = track_after_clear.clips.iter().find(|c| c.id == adj_clip.id).unwrap();
        assert_eq!(clip_after_clear.keyframes.len(), 1);
        assert_eq!(clip_after_clear.keyframes[0].id, kf3.id);
    }

    #[test]
    fn test_project_settings() {
        let (mut proj, _, _) = create_test_project();
        assert_eq!(proj.width, 1920);
        assert_eq!(proj.height, 1080);
        assert_eq!(proj.fps, 30.0);

        proj.update_settings(3840, 2160, 60.0);
        assert_eq!(proj.width, 3840);
        assert_eq!(proj.height, 2160);
        assert_eq!(proj.fps, 60.0);
    }

    #[test]
    fn test_deserialize_legacy_keyframes() {
        let legacy_json = r#"{
            "id": "test-clip",
            "media_id": "m1",
            "track_id": "t1",
            "timeline_in": 0.0,
            "timeline_out": 5.0,
            "source_in": 0.0,
            "source_out": 5.0,
            "enabled": true,
            "volume": 1.0,
            "speed": 1.0,
            "linked_clip_id": null,
            "scale": 1.0,
            "rotation": 2.0,
            "anchor_x": 0.5,
            "anchor_y": 0.5,
            "keyframes": [
              {
                "id": "3d4281a9-d92a-4461-b988-09723a0995f8",
                "time": 0.0,
                "scale": 1.7,
                "rotation": 2.0,
                "anchor_x": 0.5,
                "anchor_y": 0.5
              },
              {
                "id": "f393389d-0308-4e34-98a7-084487d96219",
                "time": 2.0,
                "scale": 1.08,
                "rotation": 2.0,
                "anchor_x": 0.5,
                "anchor_y": 0.5
              }
            ],
            "is_adjustment": false
        }"#;

        let clip: Clip = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(clip.keyframes.len(), 4); // 2 scale + 2 rotation
        let scale_kfs: Vec<_> = clip.keyframes.iter().filter(|k| k.property == "scale").collect();
        assert_eq!(scale_kfs.len(), 2);
        assert_eq!(scale_kfs[0].value, 1.7);
        assert_eq!(scale_kfs[1].value, 1.08);

        let rot_kfs: Vec<_> = clip.keyframes.iter().filter(|k| k.property == "rotation").collect();
        assert_eq!(rot_kfs.len(), 2);
        assert_eq!(rot_kfs[0].value, 2.0);
        assert_eq!(rot_kfs[1].value, 2.0);
    }

    #[test]
    fn test_adjustment_layer_default_duration_and_unbounded_trimming() {
        let (mut proj, _, v_track_id) = create_test_project();

        // 1. Ensure asset created in media pool has 5.0 seconds default
        let asset = proj.ensure_adjustment_layer_asset();
        assert_eq!(asset.duration_seconds, 5.0);
        assert_eq!(asset.media_type, MediaType::Adjustment);

        // 2. Add adjustment layer from media pool without explicit duration -> defaults to 5.0s
        let clip = proj.add_clip_to_track(&v_track_id, &asset.id, 10.0, None).unwrap();
        assert!(clip.is_adjustment);
        assert_eq!(clip.timeline_in, 10.0);
        assert_eq!(clip.timeline_out, 15.0);
        assert_eq!(clip.source_in, 0.0);
        assert_eq!(clip.source_out, 5.0);

        // 3. Trim adjustment layer beyond 5.0 seconds (e.g. 25.0s) -> should NOT be clamped to 5s
        proj.trim_clip(&clip.id, 10.0, 35.0, 0.0, 25.0).unwrap();
        let track = proj.find_track(&v_track_id).unwrap();
        let trimmed_clip = track.clips.iter().find(|c| c.id == clip.id).unwrap();
        assert_eq!(trimmed_clip.timeline_in, 10.0);
        assert_eq!(trimmed_clip.timeline_out, 35.0);
        assert_eq!(trimmed_clip.source_out, 25.0);
    }

    #[test]
    fn test_deserialize_user_project_file() {
        let path = "C:/Users/Andika/Downloads/project.vproj";
        if std::path::Path::new(path).exists() {
            let content = std::fs::read_to_string(path).expect("Failed to read user project file");
            let proj: Project = serde_json::from_str(&content).expect("Failed to parse user project file");
            assert_eq!(proj.name, "project");
            assert_eq!(proj.width, 1080);
            assert_eq!(proj.height, 1920);
            assert_eq!(proj.timeline.video_tracks[1].clips[0].keyframes.len(), 4);
        }
    }
}


