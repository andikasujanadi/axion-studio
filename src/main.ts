import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

export interface ExportInfo {
  width: number;
  height: number;
  fps: number;
  total_duration: number;
  video_clip_count: number;
  audio_clip_count: number;
  default_output_path: string;
}

export interface RenderProgress {
  percentage: number;
  current_time_sec: number;
  total_duration_sec: number;
  fps: number;
  speed: string;
  frame: number;
  bitrate_kbps: number;
  total_size_bytes: number;
  elapsed_sec: number;
  eta_sec: number;
  phase: "preparing" | "rendering" | "finalizing" | "complete" | "cancelled" | "error";
  log_line?: string | null;
  error?: string | null;
  output_path: string;
}

export interface MediaAsset {
  id: string;
  original_path: string;
  file_name: string;
  media_type: "Video" | "Audio" | "Image" | "Adjustment";
  duration_seconds: number;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  file_size_bytes: number;
}

export interface Keyframe {
  id: string;
  property: string; // "scale" | "rotation" | "anchor_x" | "anchor_y" | "opacity" | "volume"
  time: number;
  value: number;
}
export type TransformKeyframe = Keyframe;

export interface Clip {
  id: string;
  media_id: string;
  track_id: string;
  timeline_in: number;
  timeline_out: number;
  source_in: number;
  source_out: number;
  enabled: boolean;
  volume: number;
  speed: number;
  linked_clip_id: string | null;
  assigned_audio_track_id?: string | null;
  scale?: number;
  rotation?: number;
  anchor_x?: number;
  anchor_y?: number;
  keyframes?: Keyframe[];
  is_adjustment?: boolean;
}

export interface Track {
  id: string;
  name: string;
  track_type: "Video" | "Audio";
  visible: boolean;
  muted: boolean;
  volume: number;
  locked: boolean;
  clips: Clip[];
}

export interface Marker {
  id: string;
  time: number;
  name: string;
  color: string;
}

export interface SubtitleWord {
  word: string;
  start: number;
  end: number;
}

export interface SubtitleItem {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: SubtitleWord[];
}

export interface SubtitleStyle {
  font_family: string;
  font_size: number;
  font_weight: string;
  text_transform: string;
  color: string;
  stroke_color: string;
  stroke_width: number;
  stroke_enabled: boolean;
  bg_color: string;
  bg_enabled: boolean;
  bg_padding: number;
  bg_radius: number;
  shadow_color: string;
  shadow_blur: number;
  shadow_offset_x: number;
  shadow_offset_y: number;
  shadow_enabled: boolean;
  position_y: number;
  align: string;
  highlight_enabled: boolean;
  highlight_color: string;
  highlight_bg: string;
  highlight_style: string;
}

export interface Project {
  name: string;
  width: number;
  height: number;
  fps: number;
  sample_rate: number;
  media_pool: Record<string, MediaAsset>;
  timeline: {
    video_tracks: Track[];
    audio_tracks: Track[];
  };
  markers?: Marker[];
  subtitles?: SubtitleItem[];
  subtitle_style?: SubtitleStyle;
}

export interface ContextMenuItem {
  header?: string;
  divider?: boolean;
  icon?: string;
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  action?: () => void;
}

export type ModalVariant = "info" | "warning" | "error" | "success";

export interface ModalOptions {
  title: string;
  variant?: ModalVariant;
  isWarning?: boolean;
  icon?: string;
  messageHtml: string;
  confirmText?: string;
  confirmDanger?: boolean;
  showCancel?: boolean;
  cancelText?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
}

export interface SystemInfo {
  app_name: string;
  app_version: string;
  os_name: string;
  os_version: string;
  architecture: string;
  computer_name: string;
  cpu_model: string;
  cpu_threads: number;
  total_ram_mb: number;
  free_ram_mb: number;
  gpus: string[];
  ffmpeg_version: string;
  ffmpeg_hwaccels: string[];
}

class VideoEditorApp {
  project: Project | null = null;
  playhead: number = 0; // in seconds
  isPlaying: boolean = false;
  pixelsPerSecond: number = 40;
  selectedClipIds: Set<string> = new Set();
  isSnapping: boolean = true;
  masterVolume: number = 1.0;

  // Active Tool: "select" (V) or "razor" (C)
  activeTool: "select" | "razor" = "select";

  // In / Out Work Area Range (in seconds)
  markIn: number | null = null;
  markOut: number | null = null;
  isLooping: boolean = false;

  // Media Library view state & manual order
  mediaViewMode: "grid" | "list" = "grid";
  mediaOrder: string[] = [];

  // Monitor preview mode: "program" (timeline) or "source" (single asset preview)
  previewMode: "program" | "source" = "program";
  previewSourceAsset: MediaAsset | null = null;
  sourcePlayhead: number = 0;

  // Decoupled media caches: zero mutual interference between video decoding and audio playback
  videoElements: Map<string, HTMLVideoElement> = new Map(); // keyed by asset.id (always muted = true, hardware canvas decode)
  imageElements: Map<string, HTMLImageElement> = new Map(); // keyed by asset.id
  clipAudioElements: Map<string, HTMLAudioElement> = new Map(); // keyed by clip.id (dedicated audio element per clip)
  sourceAudioElement: HTMLAudioElement | null = null; // for source asset preview mode
  attachedAudioTrackMap: Map<string, string> = new Map(); // keyed by video clip.id -> assigned audio track.id

  // Animation loop clock & scrubbing state
  lastAnimTime: number = 0;
  isScrubbing: boolean = false;
  scrubRafId: number | null = null;
  cachedScrollRect: DOMRect | null = null;
  cachedSysInfo: SystemInfo | null = null;
  activeLeftTab: "media" | "subtitles" = "media";
  activeRightTab: "effects" | "properties" = "effects";
  selectedSubtitleId: string | null = null;
  activeSubtitleSubTab: "list" | "style" = "list";
  activeSubtitlePreset: string = "viral";
  activeTransientTransform: Map<string, {
    scale?: number;
    rotation?: number;
    anchorX?: number;
    anchorY?: number;
  }> = new Map();
  pendingVideoSeeks: Map<string, number> = new Map(); // assetId -> latest pending source target time

  // DOM Elements
  previewCanvas!: HTMLCanvasElement;
  ctx!: CanvasRenderingContext2D;
  scratchCanvas: HTMLCanvasElement | null = null;
  scratchCtx: CanvasRenderingContext2D | null = null;
  hiddenMediaCache!: HTMLElement;
  timecodeCurrent!: HTMLElement;
  timecodeDuration!: HTMLElement;
  playIcon!: HTMLElement;
  mediaListContainer!: HTMLElement;
  trackHeadersContainer!: HTMLElement;
  trackLanesContainer!: HTMLElement;
  timelineScrollArea!: HTMLElement;
  timelineContentArea!: HTMLElement;
  playheadMarker!: HTMLElement;
  playheadHead!: HTMLElement;
  rulerCanvas!: HTMLCanvasElement;
  rulerCtx!: CanvasRenderingContext2D;
  inspectorContent!: HTMLElement;
  zoomSlider!: HTMLInputElement;
  zoomLabel!: HTMLElement;
  snapBtn!: HTMLElement;
  selectionBox!: HTMLElement;
  monitorBadge!: HTMLElement;
  btnMediaGrid!: HTMLElement;
  btnMediaList!: HTMLElement;
  draggedMediaId: string | null = null;
  activeDraggedAsset: MediaAsset | null = null;
  timelineDropPreview!: HTMLElement;
  customContextMenu!: HTMLElement;
  appModalOverlay!: HTMLElement;

  // Tools, In/Out Range, Markers & Razor Guide DOM Elements
  btnToolSelect!: HTMLElement;
  btnToolRazor!: HTMLElement;
  btnMarkIn!: HTMLElement;
  btnMarkOut!: HTMLElement;
  btnClearInOut!: HTMLElement;
  btnAddMarker!: HTMLElement;
  btnLoopRange!: HTMLElement;
  rulerInOutBand!: HTMLElement;
  rulerInHandle!: HTMLElement;
  rulerOutHandle!: HTMLElement;
  rulerMarkersContainer!: HTMLElement;
  razorGuideLine!: HTMLElement;
  razorGuideBadge!: HTMLElement;

  async init() {
    this.loadTheme();
    this.loadUiStyle();
    this.loadWindowControls();
    this.loadPanelDimensions();
    this.bindDomElements();
    this.setupEventListeners();
    this.setupPanelResizers();
    await this.fetchProject();
    this.setupAnimationLoop();
    invoke<SystemInfo>("get_system_info").then((info) => {
      this.cachedSysInfo = info;
    }).catch(() => {});
  }

  bindDomElements() {
    this.previewCanvas = document.getElementById("preview-canvas") as HTMLCanvasElement;
    this.ctx = this.previewCanvas.getContext("2d")!;
    this.hiddenMediaCache = document.getElementById("hidden-media-cache")!;
    this.timecodeCurrent = document.getElementById("timecode-current")!;
    this.timecodeDuration = document.getElementById("timecode-duration")!;
    this.playIcon = document.getElementById("play-icon")!;
    this.mediaListContainer = document.getElementById("media-list")!;
    this.trackHeadersContainer = document.getElementById("track-headers-container")!;
    this.trackLanesContainer = document.getElementById("track-lanes-container")!;
    this.timelineScrollArea = document.getElementById("timeline-scroll-area")!;
    this.timelineContentArea = document.getElementById("timeline-content-area")!;
    this.playheadMarker = document.getElementById("playhead-marker")!;
    this.playheadHead = document.getElementById("playhead-head")!;
    this.rulerCanvas = document.getElementById("ruler-canvas") as HTMLCanvasElement;
    this.rulerCtx = this.rulerCanvas.getContext("2d")!;
    this.inspectorContent = document.getElementById("inspector-content")!;
    this.zoomSlider = document.getElementById("timeline-zoom-slider") as HTMLInputElement;
    this.zoomLabel = document.getElementById("zoom-value-label")!;
    this.snapBtn = document.getElementById("btn-tool-snap")!;
    this.selectionBox = document.getElementById("selection-box")!;
    this.monitorBadge = document.getElementById("monitor-mode-badge")!;
    this.btnMediaGrid = document.getElementById("btn-media-view-grid")!;
    this.btnMediaList = document.getElementById("btn-media-view-list")!;
    this.timelineDropPreview = document.getElementById("timeline-drop-preview")!;
    this.customContextMenu = document.getElementById("custom-context-menu")!;
    this.appModalOverlay = document.getElementById("app-modal-overlay")!;

    this.btnToolSelect = document.getElementById("btn-tool-select")!;
    this.btnToolRazor = document.getElementById("btn-tool-razor")!;
    this.btnMarkIn = document.getElementById("btn-mark-in")!;
    this.btnMarkOut = document.getElementById("btn-mark-out")!;
    this.btnClearInOut = document.getElementById("btn-clear-in-out")!;
    this.btnAddMarker = document.getElementById("btn-add-marker")!;
    this.btnLoopRange = document.getElementById("btn-loop-range")!;
    this.rulerInOutBand = document.getElementById("ruler-in-out-band")!;
    this.rulerInHandle = document.getElementById("ruler-in-handle")!;
    this.rulerOutHandle = document.getElementById("ruler-out-handle")!;
    this.rulerMarkersContainer = document.getElementById("ruler-markers-container")!;
    this.razorGuideLine = document.getElementById("razor-guide-line")!;
    this.razorGuideBadge = document.getElementById("razor-guide-badge")!;
  }

  setupEventListeners() {
    // Custom context menu everywhere based on element/region
    window.addEventListener("contextmenu", (e) => {
      this.handleGlobalContextMenu(e);
    });

    document.addEventListener("click", () => {
      this.hideContextMenu();
    });

    // Left panel tabs (Media Library vs Captions)
    document.getElementById("tab-btn-media")?.addEventListener("click", () => this.switchLeftTab("media"));
    document.getElementById("tab-btn-subtitles")?.addEventListener("click", () => this.switchLeftTab("subtitles"));
    document.getElementById("btn-quick-captions")?.addEventListener("click", () => this.switchLeftTab("subtitles"));

    // Right panel tabs (Effect Controls vs Properties)
    document.getElementById("tab-btn-effects")?.addEventListener("click", () => this.switchRightTab("effects"));
    document.getElementById("tab-btn-properties")?.addEventListener("click", () => this.switchRightTab("properties"));
    this.setupSubtitleListeners();

    this.setupTimelineDropHandlers();

    // Media library view toggles & sort
    this.btnMediaGrid?.addEventListener("click", () => {
      this.mediaViewMode = "grid";
      this.btnMediaGrid.classList.add("active");
      this.btnMediaList.classList.remove("active");
      this.renderMediaBin();
    });

    this.btnMediaList?.addEventListener("click", () => {
      this.mediaViewMode = "list";
      this.btnMediaList.classList.add("active");
      this.btnMediaGrid.classList.remove("active");
      this.renderMediaBin();
    });

    // Tool switcher buttons (Selection vs Razor)
    this.btnToolSelect?.addEventListener("click", () => this.setTool("select"));
    this.btnToolRazor?.addEventListener("click", () => this.setTool("razor"));

    // In / Out Range & Markers & Loop Playback
    this.btnMarkIn?.addEventListener("click", () => this.setMarkIn());
    this.btnMarkOut?.addEventListener("click", () => this.setMarkOut());
    this.btnClearInOut?.addEventListener("click", () => this.clearInOut());
    this.btnAddMarker?.addEventListener("click", () => this.handleMarkerShortcut());
    this.btnLoopRange?.addEventListener("click", () => this.toggleLoopRange());

    // Toolbar buttons
    document.getElementById("btn-tool-undo")?.addEventListener("click", () => this.undo());
    document.getElementById("btn-tool-redo")?.addEventListener("click", () => this.redo());

    document.getElementById("btn-import-media")?.addEventListener("click", () => this.importMediaDialog());
    document.getElementById("dropzone-import")?.addEventListener("click", () => this.importMediaDialog());
    document.getElementById("btn-refresh-media")?.addEventListener("click", () => this.fetchProject());

    document.getElementById("btn-timeline-split")?.addEventListener("click", () => this.splitClipAtPlayhead());
    document.getElementById("btn-tool-separate")?.addEventListener("click", () => this.separateAudioSelected());
    document.getElementById("btn-timeline-delete")?.addEventListener("click", () => this.deleteSelectedClips());
    document.getElementById("btn-timeline-ripple-delete")?.addEventListener("click", () => this.rippleDeleteSelectedClips());
    document.getElementById("btn-close-all-gaps")?.addEventListener("click", () => this.closeAllGaps());

    document.getElementById("btn-tool-snap")?.addEventListener("click", () => {
      this.isSnapping = !this.isSnapping;
      this.snapBtn.classList.toggle("active", this.isSnapping);
    });

    document.getElementById("btn-add-video-track")?.addEventListener("click", () => this.addTrack("video"));
    document.getElementById("btn-add-audio-track")?.addEventListener("click", () => this.addTrack("audio"));

    document.getElementById("btn-save-project")?.addEventListener("click", () => this.saveProject());
    document.getElementById("btn-open-project")?.addEventListener("click", () => this.openProject());
    document.getElementById("btn-export-video")?.addEventListener("click", () => this.exportVideo());
    document.getElementById("btn-project-settings")?.addEventListener("click", () => this.showProjectSettingsModal());
    document.getElementById("titlebar-format-badge")?.addEventListener("click", () => this.showProjectSettingsModal());
    document.getElementById("btn-system-info")?.addEventListener("click", () => this.showSystemInfoModal());
    document.getElementById("btn-settings")?.addEventListener("click", () => this.showSettingsModal());
    document.getElementById("btn-quick-theme")?.addEventListener("click", () => this.showSettingsModal());

    // Zoom controls buttons
    document.getElementById("btn-zoom-in")?.addEventListener("click", () => this.zoomBy(10));
    document.getElementById("btn-zoom-out")?.addEventListener("click", () => this.zoomBy(-10));

    // Frameless window native controls (Windows right controls & macOS traffic lights)
    const handleMinimize = () => invoke("window_minimize").catch((err) => console.error(err));
    const handleMaximize = async () => {
      try {
        const isMax = await invoke<boolean>("window_toggle_maximize");
        this.updateMaximizeIcon(isMax);
      } catch (err) {
        console.error(err);
      }
    };
    const handleClose = () => invoke("window_close").catch((err) => console.error(err));

    document.getElementById("btn-win-minimize")?.addEventListener("click", handleMinimize);
    document.getElementById("btn-win-maximize")?.addEventListener("click", handleMaximize);
    document.getElementById("btn-win-close")?.addEventListener("click", handleClose);

    document.getElementById("btn-mac-minimize")?.addEventListener("click", handleMinimize);
    document.getElementById("btn-mac-maximize")?.addEventListener("click", handleMaximize);
    document.getElementById("btn-mac-close")?.addEventListener("click", handleClose);

    document.getElementById("btn-adw-minimize")?.addEventListener("click", handleMinimize);
    document.getElementById("btn-adw-maximize")?.addEventListener("click", handleMaximize);
    document.getElementById("btn-adw-close")?.addEventListener("click", handleClose);

    // Inspector title drag / move window functionality
    const inspectorBrand = document.getElementById("col-header-inspector");
    inspectorBrand?.addEventListener("mousedown", (e) => {
      if (e.button === 0) {
        invoke("window_start_dragging").catch(() => {});
      }
    });
    inspectorBrand?.addEventListener("dblclick", () => {
      handleMaximize();
    });

    // AXION brand logo drag / move window functionality
    const brandLogos = document.querySelectorAll<HTMLElement>(".brand-logo, #col-header-brand-logo");
    brandLogos.forEach((el) => {
      el.addEventListener("mousedown", (e) => {
        if (e.button === 0) {
          invoke("window_start_dragging").catch(() => {});
        }
      });
      el.addEventListener("dblclick", () => {
        handleMaximize();
      });
    });

    // Check initial window maximize state
    invoke<boolean>("is_window_maximized")
      .then((isMax) => this.updateMaximizeIcon(isMax))
      .catch(() => {});

    this.setupDesktopMenuBar();

    let resizeTimer: number | null = null;
    let resizeRaf: number | null = null;

    window.addEventListener("resize", () => {
      // Fluid lightweight pass on animation frame during live dragging
      if (!resizeRaf) {
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null;
          this.quickResizeSync();
        });
      }

      // Debounce full timeline rebuild and maximize state IPC to avoid saturating thread
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(async () => {
        this.renderTimeline();
        try {
          const isMax = await invoke<boolean>("is_window_maximized");
          this.updateMaximizeIcon(isMax);
        } catch (_) {}
      }, 60);
    });

    // Transport buttons
    document.getElementById("btn-play-pause")?.addEventListener("click", () => this.togglePlayback());
    document.getElementById("btn-jump-start")?.addEventListener("click", () => this.seek(0));
    document.getElementById("btn-step-back")?.addEventListener("click", () => this.stepFrame(-1));
    document.getElementById("btn-step-fwd")?.addEventListener("click", () => this.stepFrame(1));
    document.getElementById("btn-add-adj-layer")?.addEventListener("click", () => this.addAdjustmentLayer());

    const masterVolSlider = document.getElementById("master-volume-slider") as HTMLInputElement;
    masterVolSlider?.addEventListener("input", (e) => {
      this.masterVolume = parseFloat((e.target as HTMLInputElement).value);
    });

    // Zoom slider
    this.zoomSlider.addEventListener("input", (e) => {
      this.pixelsPerSecond = parseInt((e.target as HTMLInputElement).value);
      this.zoomLabel.textContent = `${this.pixelsPerSecond}px/s`;
      this.renderTimeline();
      this.updatePlayheadPosition();
    });

    // Keyboard shortcuts - strictly 1 shortcut per feature matching Adobe Premiere Pro
    window.addEventListener("keydown", (e) => {
      if (e.code === "Escape") {
        this.hideContextMenu();
        this.hideModal();
        return;
      }

      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      // Global Project & File Shortcuts
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyZ") {
        e.preventDefault();
        this.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "KeyZ") {
        e.preventDefault();
        this.redo();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "KeyS") {
        e.preventDefault();
        this.saveProjectAs();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyS") {
        e.preventDefault();
        this.saveProject();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyN") {
        e.preventDefault();
        this.newProject();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyO") {
        e.preventDefault();
        this.openProject();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyI") {
        e.preventDefault();
        this.importMediaDialog();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "KeyM") {
        e.preventDefault();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "KeyP") {
        e.preventDefault();
        this.showProjectSettingsModal();
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === "KeyA") {
        e.preventDefault();
        this.addAdjustmentLayer();
      } else if ((e.ctrlKey || e.metaKey) && (e.code === "Comma" || e.key === ",")) {
        e.preventDefault();
        this.showSettingsModal();
      } else if (e.code === "Space") {
        e.preventDefault();
        this.togglePlayback();
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
        e.preventDefault();
        this.splitClipAtPlayhead();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyC") {
        e.preventDefault();
        this.addSubtitleAtPlayhead();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyC") {
        e.preventDefault();
        this.setTool("razor");
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyV") {
        e.preventDefault();
        this.setTool("select");
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyI") {
        e.preventDefault();
        this.setMarkIn();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyO") {
        e.preventDefault();
        this.setMarkOut();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyX") {
        e.preventDefault();
        this.clearInOut();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyM") {
        e.preventDefault();
        this.handleMarkerShortcut();
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyL") {
        e.preventDefault();
        this.toggleLoopRange();
      } else if (!e.shiftKey && (e.code === "Delete" || e.code === "Backspace")) {
        e.preventDefault();
        this.deleteSelectedClips();
      } else if (e.shiftKey && (e.code === "Delete" || e.code === "Backspace")) {
        e.preventDefault();
        this.rippleDeleteSelectedClips();
      } else if (!e.altKey && !e.shiftKey && e.code === "ArrowLeft") {
        e.preventDefault();
        this.stepFrame(-1);
      } else if (!e.altKey && !e.shiftKey && e.code === "ArrowRight") {
        e.preventDefault();
        this.stepFrame(1);
      } else if (e.shiftKey && e.code === "KeyE") {
        e.preventDefault();
        this.toggleSelectedClipsEnabled();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyS") {
        e.preventDefault();
        this.toggleSnapping();
      } else if (e.code === "Home") {
        e.preventDefault();
        this.seek(0);
      } else if (e.code === "End") {
        e.preventDefault();
        this.seek(this.getTimelineMaxTime());
      } else if ((e.key === "=" || e.key === "+") && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        this.pixelsPerSecond = Math.min(200, this.pixelsPerSecond + 10);
        this.zoomSlider.value = this.pixelsPerSecond.toString();
        this.zoomLabel.textContent = `${this.pixelsPerSecond}px/s`;
        this.renderTimeline();
      } else if (e.key === "-" && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        this.pixelsPerSecond = Math.max(10, this.pixelsPerSecond - 10);
        this.zoomSlider.value = this.pixelsPerSecond.toString();
        this.zoomLabel.textContent = `${this.pixelsPerSecond}px/s`;
        this.renderTimeline();
      } else if (e.key === "\\" && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        this.resetZoom();
      // Motion & Transform shortcuts for selected clip:
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        const selectedClip = this.getFirstSelectedClip();
        if (selectedClip) {
          this.toggleKeyframeAtPlayhead(selectedClip);
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.code === "BracketLeft" || e.key === "[")) {
        e.preventDefault();
        const selectedClip = this.getFirstSelectedClip();
        if (selectedClip) {
          this.jumpToPreviousKeyframe(selectedClip);
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.code === "BracketRight" || e.key === "]")) {
        e.preventDefault();
        const selectedClip = this.getFirstSelectedClip();
        if (selectedClip) {
          this.jumpToNextKeyframe(selectedClip);
        }
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "ArrowUp") {
        e.preventDefault();
        this.stepSelectedClipScale(0.05);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "ArrowDown") {
        e.preventDefault();
        this.stepSelectedClipScale(-0.05);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "ArrowLeft") {
        e.preventDefault();
        this.stepSelectedClipRotation(-5);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "ArrowRight") {
        e.preventDefault();
        this.stepSelectedClipRotation(5);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyR") {
        e.preventDefault();
        const selectedClip = this.getFirstSelectedClip();
        if (selectedClip) {
          this.resetClipTransform(selectedClip);
        }
      }
    });

    // Timeline scrubbing and marquee selection
    this.setupTimelineInteractions();
  }

  setupTimelineInteractions() {
    // High-performance ruler and playhead scrubbing
    const handleRulerScrub = (e: MouseEvent) => {
      const rect = this.cachedScrollRect || this.timelineScrollArea.getBoundingClientRect();
      const scrollLeft = this.timelineScrollArea.scrollLeft;
      const clickX = e.clientX - rect.left + scrollLeft;
      const targetTime = Math.max(0, clickX / this.pixelsPerSecond);

      if (this.previewMode === "source") {
        this.sourcePlayhead = targetTime;
        this.timecodeCurrent.textContent = this.formatTimecode(this.sourcePlayhead);
      } else {
        this.playhead = targetTime;
        this.updatePlayheadPosition();
      }

      // Schedule video frame render coalesced with screen refresh rate
      if (this.scrubRafId == null) {
        this.scrubRafId = requestAnimationFrame(() => {
          this.scrubRafId = null;
          this.renderCurrentFrame(true);
        });
      }
    };

    let isRulerDragging = false;
    this.rulerCanvas.addEventListener("mousedown", (e) => {
      if (this.isPlaying) {
        this.togglePlayback();
      }
      this.switchMonitorMode("program");
      isRulerDragging = true;
      this.isScrubbing = true;
      this.cachedScrollRect = this.timelineScrollArea.getBoundingClientRect();
      handleRulerScrub(e);
    });

    this.playheadHead.addEventListener("mousedown", (e) => {
      if (this.isPlaying) {
        this.togglePlayback();
      }
      this.switchMonitorMode("program");
      isRulerDragging = true;
      this.isScrubbing = true;
      this.cachedScrollRect = this.timelineScrollArea.getBoundingClientRect();
      handleRulerScrub(e);
      e.stopPropagation();
    });

    this.playheadMarker.addEventListener("mousedown", (e) => {
      if (this.isPlaying) {
        this.togglePlayback();
      }
      this.switchMonitorMode("program");
      isRulerDragging = true;
      this.isScrubbing = true;
      this.cachedScrollRect = this.timelineScrollArea.getBoundingClientRect();
      handleRulerScrub(e);
      e.stopPropagation();
    });

    window.addEventListener("mousemove", (e) => {
      if (isRulerDragging) {
        handleRulerScrub(e);
      }
    });

    window.addEventListener("mouseup", () => {
      if (isRulerDragging) {
        isRulerDragging = false;
        this.isScrubbing = false;
        this.cachedScrollRect = null;
        if (this.scrubRafId != null) {
          cancelAnimationFrame(this.scrubRafId);
          this.scrubRafId = null;
        }
        this.renderCurrentFrame(false);
      }
    });

    // Synchronize vertical scroll between timeline lanes and track headers
    this.timelineScrollArea.addEventListener("scroll", () => {
      this.trackHeadersContainer.scrollTop = this.timelineScrollArea.scrollTop;
    }, { passive: true });

    const trackHeadersWrap = document.querySelector<HTMLElement>(".track-headers");
    trackHeadersWrap?.addEventListener("wheel", (e) => {
      this.timelineScrollArea.scrollTop += e.deltaY;
    }, { passive: true });

    // Marquee / Box Selection on blank timeline space
    let isMarqueeDragging = false;
    let marqueeStartX = 0;
    let marqueeStartY = 0;

    this.timelineContentArea.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement;
      // If clicking directly on empty track lane or empty content area
      if (
        target === this.timelineContentArea ||
        target.classList.contains("track-lane") ||
        target.classList.contains("track-lanes-container")
      ) {
        this.switchMonitorMode("program");
        if (!e.shiftKey && !e.ctrlKey) {
          this.selectedClipIds.clear();
          this.renderTimeline();
          this.renderInspector();
        }

        const rect = this.timelineContentArea.getBoundingClientRect();
        marqueeStartX = e.clientX - rect.left;
        marqueeStartY = e.clientY - rect.top;
        isMarqueeDragging = true;

        this.selectionBox.style.left = `${marqueeStartX}px`;
        this.selectionBox.style.top = `${marqueeStartY}px`;
        this.selectionBox.style.width = "0px";
        this.selectionBox.style.height = "0px";
        this.selectionBox.style.display = "block";
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (!isMarqueeDragging) return;

      const rect = this.timelineContentArea.getBoundingClientRect();
      const curX = Math.max(0, e.clientX - rect.left);
      const curY = Math.max(0, e.clientY - rect.top);

      const boxLeft = Math.min(marqueeStartX, curX);
      const boxTop = Math.min(marqueeStartY, curY);
      const boxWidth = Math.abs(curX - marqueeStartX);
      const boxHeight = Math.abs(curY - marqueeStartY);

      this.selectionBox.style.left = `${boxLeft}px`;
      this.selectionBox.style.top = `${boxTop}px`;
      this.selectionBox.style.width = `${boxWidth}px`;
      this.selectionBox.style.height = `${boxHeight}px`;

      // Intersect selection box with all clip elements using accurate viewport bounding rects
      const boxRect = this.selectionBox.getBoundingClientRect();

      const clipEls = this.trackLanesContainer.querySelectorAll<HTMLElement>(".timeline-clip");
      clipEls.forEach((el) => {
        const clipId = el.dataset.clipId || el.dataset.parentVideoClipId;
        if (!clipId) return;

        const elRect = el.getBoundingClientRect();

        const intersects = !(
          elRect.right < boxRect.left ||
          elRect.left > boxRect.right ||
          elRect.bottom < boxRect.top ||
          elRect.top > boxRect.bottom
        );

        if (intersects) {
          this.selectedClipIds.add(clipId);
          el.classList.add("selected");
        } else if (!e.shiftKey && !e.ctrlKey) {
          this.selectedClipIds.delete(clipId);
          el.classList.remove("selected");
        }
      });
    });

    window.addEventListener("mouseup", () => {
      if (isMarqueeDragging) {
        isMarqueeDragging = false;
        this.selectionBox.style.display = "none";
        this.renderTimeline();
        this.renderInspector();
      }
    });

    // In / Out draggable handles
    let isDraggingInHandle = false;
    let isDraggingOutHandle = false;

    this.rulerInHandle?.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      isDraggingInHandle = true;
    });

    this.rulerOutHandle?.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      isDraggingOutHandle = true;
    });

    window.addEventListener("mousemove", (e) => {
      if (isDraggingInHandle) {
        const rect = this.timelineScrollArea.getBoundingClientRect();
        const scrollLeft = this.timelineScrollArea.scrollLeft;
        let mouseX = e.clientX - rect.left + scrollLeft;
        let timeSec = Math.max(0, mouseX / this.pixelsPerSecond);

        if (this.isSnapping) {
          const snapThreshold = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets();
          for (const tgt of targets) {
            if (Math.abs(timeSec - tgt) < snapThreshold) {
              timeSec = tgt;
              break;
            }
          }
        }

        if (this.markOut !== null && timeSec > this.markOut - 0.1) {
          timeSec = Math.max(0, this.markOut - 0.1);
        }
        this.markIn = timeSec;
        this.updateInOutVisuals();
      } else if (isDraggingOutHandle) {
        const rect = this.timelineScrollArea.getBoundingClientRect();
        const scrollLeft = this.timelineScrollArea.scrollLeft;
        let mouseX = e.clientX - rect.left + scrollLeft;
        let timeSec = Math.max(0, mouseX / this.pixelsPerSecond);

        if (this.isSnapping) {
          const snapThreshold = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets();
          for (const tgt of targets) {
            if (Math.abs(timeSec - tgt) < snapThreshold) {
              timeSec = tgt;
              break;
            }
          }
        }

        if (this.markIn !== null && timeSec < this.markIn + 0.1) {
          timeSec = this.markIn + 0.1;
        }
        this.markOut = timeSec;
        this.updateInOutVisuals();
      }
    });

    window.addEventListener("mouseup", () => {
      if (isDraggingInHandle || isDraggingOutHandle) {
        isDraggingInHandle = false;
        isDraggingOutHandle = false;
      }
    });

    // Razor Cut Tool: Mouse Tracking & Cut Guide Line
    this.timelineContentArea?.addEventListener("mousemove", (e) => {
      if (this.activeTool === "razor") {
        const contentRect = this.timelineContentArea.getBoundingClientRect();
        let mouseX = e.clientX - contentRect.left;
        let cutTime = Math.max(0, mouseX / this.pixelsPerSecond);

        if (this.isSnapping) {
          const snapThreshold = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets();
          for (const tgt of targets) {
            if (Math.abs(cutTime - tgt) < snapThreshold) {
              cutTime = tgt;
              mouseX = cutTime * this.pixelsPerSecond;
              break;
            }
          }
        }

        if (this.razorGuideLine) {
          this.razorGuideLine.style.display = "block";
          this.razorGuideLine.style.left = `${mouseX}px`;
        }
        if (this.razorGuideBadge) {
          this.razorGuideBadge.textContent = this.formatTimecode(cutTime);
        }
      } else {
        if (this.razorGuideLine) this.razorGuideLine.style.display = "none";
      }
    });

    this.timelineContentArea?.addEventListener("mouseleave", () => {
      if (this.razorGuideLine) this.razorGuideLine.style.display = "none";
    });
  }

  setupTimelineDropHandlers() {
    const scrollContainer = this.timelineScrollArea;
    const contentArea = this.timelineContentArea;
    if (!scrollContainer || !contentArea) return;

    const findLaneAtY = (clientY: number): HTMLElement | null => {
      const lanes = Array.from(this.trackLanesContainer.querySelectorAll<HTMLElement>(".track-lane"));
      if (lanes.length === 0) return null;
      for (const l of lanes) {
        const rect = l.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          return l;
        }
      }
      // If clientY is slightly between or near lanes, find closest lane vertically
      let closestLane: HTMLElement | null = null;
      let minDistance = Infinity;
      for (const l of lanes) {
        const rect = l.getBoundingClientRect();
        const midY = (rect.top + rect.bottom) / 2;
        const dist = Math.abs(clientY - midY);
        if (dist < minDistance) {
          minDistance = dist;
          closestLane = l;
        }
      }
      return closestLane;
    };

    const getActiveDraggedAsset = (e?: DragEvent): MediaAsset | null => {
      if (this.activeDraggedAsset) return this.activeDraggedAsset;
      if ((window as any)._activeDraggedAsset) return (window as any)._activeDraggedAsset;
      if (!this.project) return null;
      let id = this.draggedMediaId || (window as any)._draggedMediaId;
      if (!id && e?.dataTransfer) {
        try {
          id = e.dataTransfer.getData("application/x-media-asset-id") || e.dataTransfer.getData("text/plain");
        } catch (_) {}
      }
      if (id && this.project.media_pool[id]) {
        return this.project.media_pool[id];
      }
      return null;
    };

    const handleDragEnter = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }
    };

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
      }

      const asset = getActiveDraggedAsset(e);
      if (!asset || !this.project) return;

      const lane = findLaneAtY(e.clientY);
      const contentRect = this.timelineContentArea.getBoundingClientRect();
      const mouseX = e.clientX - contentRect.left;
      const duration = (asset.media_type === "Adjustment" || asset.media_type === "Image")
        ? (asset.duration_seconds > 0 && asset.duration_seconds !== 3600.0 ? asset.duration_seconds : 5.0)
        : (asset.duration_seconds > 0 ? asset.duration_seconds : 5.0);
      let timeSec = Math.max(0, mouseX / this.pixelsPerSecond);

      if (this.isSnapping) {
        const snapThresholdSec = 10 / this.pixelsPerSecond;
        if (Math.abs(timeSec - this.playhead) < snapThresholdSec) {
          timeSec = this.playhead;
        }
        for (const track of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
          for (const clip of track.clips) {
            if (Math.abs(timeSec - clip.timeline_in) < snapThresholdSec) {
              timeSec = clip.timeline_in;
            } else if (Math.abs(timeSec - clip.timeline_out) < snapThresholdSec) {
              timeSec = clip.timeline_out;
            }
          }
        }
      }

      let targetTrack: Track | undefined;
      if (lane && lane.dataset.trackId) {
        targetTrack = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks].find(
          (t) => t.id === lane.dataset.trackId
        );
      }

      if (!targetTrack) {
        if (asset.media_type === "Audio") {
          targetTrack = this.project.timeline.audio_tracks[0];
        } else {
          targetTrack = this.project.timeline.video_tracks[0];
        }
      }

      const isAudioTrack = targetTrack?.track_type === "Audio";
      const isInvalid =
        (asset.media_type === "Audio" && !isAudioTrack) ||
        (asset.media_type !== "Audio" && isAudioTrack);

      if (this.timelineDropPreview) {
        this.timelineDropPreview.style.display = "flex";
        this.timelineDropPreview.className = isInvalid ? "invalid" : "";

        if (targetTrack) {
          const targetLaneEl = this.trackLanesContainer.querySelector(
            `[data-track-id="${targetTrack.id}"]`
          ) as HTMLElement;
          if (targetLaneEl) {
            const laneRect = targetLaneEl.getBoundingClientRect();
            const topPx = Math.round(laneRect.top - contentRect.top + 4);
            this.timelineDropPreview.style.top = `${topPx}px`;

            // Visual lane highlight
            this.trackLanesContainer.querySelectorAll<HTMLElement>(".track-lane").forEach((l) => {
              if (l === targetLaneEl && !isInvalid) {
                l.classList.add("drag-target");
              } else {
                l.classList.remove("drag-target");
              }
            });
          } else {
            this.timelineDropPreview.style.top = "4px";
          }
        }

        const leftPx = timeSec * this.pixelsPerSecond;
        const widthPx = Math.max(20, duration * this.pixelsPerSecond);
        this.timelineDropPreview.style.left = `${leftPx}px`;
        this.timelineDropPreview.style.width = `${widthPx}px`;
        this.timelineDropPreview.innerHTML = `
          <i class="bi ${
            asset.media_type === "Audio"
              ? "bi-music-note-beamed"
              : asset.media_type === "Image"
              ? "bi-image"
              : asset.media_type === "Adjustment"
              ? "bi-layers-fill"
              : "bi-film"
          }"></i>
          <span>${isInvalid ? "Incompatible Track" : (asset.media_type === "Adjustment" ? "Adjustment Layer (5s)" : asset.file_name)}</span>
        `;
      }
    };

    let isProcessingDrop = false;
    const handleDrop = async (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (isProcessingDrop) return;

      if (this.timelineDropPreview) {
        this.timelineDropPreview.style.display = "none";
      }
      this.trackLanesContainer.querySelectorAll(".track-lane").forEach((l) => l.classList.remove("drag-target"));

      const asset = getActiveDraggedAsset(e);
      if (!asset || !this.project) return;

      isProcessingDrop = true;
      const lane = findLaneAtY(e.clientY);
      let targetTrack: Track | undefined;
      if (lane && lane.dataset.trackId) {
        targetTrack = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks].find(
          (t) => t.id === lane.dataset.trackId
        );
      }

      if (asset.media_type === "Audio") {
        if (!targetTrack || targetTrack.track_type !== "Audio") {
          targetTrack = this.project.timeline.audio_tracks[0];
        }
      } else {
        if (!targetTrack || targetTrack.track_type !== "Video") {
          targetTrack = this.project.timeline.video_tracks[0];
        }
      }

      if (!targetTrack) {
        isProcessingDrop = false;
        return;
      }

      const contentRect = this.timelineContentArea.getBoundingClientRect();
      const mouseX = e.clientX - contentRect.left;
      let timeSec = Math.max(0, mouseX / this.pixelsPerSecond);

      if (this.isSnapping) {
        const snapThresholdSec = 10 / this.pixelsPerSecond;
        if (Math.abs(timeSec - this.playhead) < snapThresholdSec) {
          timeSec = this.playhead;
        }
        for (const track of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
          for (const clip of track.clips) {
            if (Math.abs(timeSec - clip.timeline_in) < snapThresholdSec) {
              timeSec = clip.timeline_in;
            } else if (Math.abs(timeSec - clip.timeline_out) < snapThresholdSec) {
              timeSec = clip.timeline_out;
            }
          }
        }
      }

      const duration = (asset.media_type === "Adjustment" || asset.media_type === "Image")
        ? (asset.duration_seconds > 0 && asset.duration_seconds !== 3600.0 ? asset.duration_seconds : 5.0)
        : (asset.duration_seconds > 0 ? asset.duration_seconds : 5.0);

      try {
        await invoke("add_clip", {
          trackId: targetTrack.id,
          mediaId: asset.id,
          timelineIn: timeSec,
          duration: duration,
        });
        await this.fetchProject();
      } catch (err) {
        console.error("Failed to add clip via drop:", err);
      } finally {
        this.draggedMediaId = null;
        (window as any)._draggedMediaId = null;
        this.activeDraggedAsset = null;
        (window as any)._activeDraggedAsset = null;
        isProcessingDrop = false;
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      if (e.relatedTarget && (contentArea.contains(e.relatedTarget as Node) || scrollContainer.contains(e.relatedTarget as Node))) {
        return;
      }
      const rect = scrollContainer.getBoundingClientRect();
      if (
        !e.relatedTarget ||
        e.clientX <= rect.left ||
        e.clientX >= rect.right ||
        e.clientY <= rect.top ||
        e.clientY >= rect.bottom
      ) {
        if (this.timelineDropPreview) {
          this.timelineDropPreview.style.display = "none";
        }
        this.trackLanesContainer.querySelectorAll(".track-lane").forEach((l) => l.classList.remove("drag-target"));
      }
    };

    const dropTargets = [
      scrollContainer,
      contentArea,
      this.trackLanesContainer,
      document.getElementById("timeline-body-wrap"),
      document.getElementById("timeline-section"),
    ].filter(Boolean) as HTMLElement[];

    dropTargets.forEach((el) => {
      el.addEventListener("dragenter", handleDragEnter);
      el.addEventListener("dragover", handleDragOver);
      el.addEventListener("drop", handleDrop);
      el.addEventListener("dragleave", handleDragLeave);
    });
  }

  showModal(options: ModalOptions) {
    if (!this.appModalOverlay) return;

    const variant = options.variant || (options.isWarning ? "warning" : "info");
    let defaultIcon = "bi-info-circle-fill";
    if (variant === "error") defaultIcon = "bi-x-circle-fill";
    else if (variant === "warning") defaultIcon = "bi-exclamation-triangle-fill";
    else if (variant === "success") defaultIcon = "bi-check-circle-fill";

    const iconClass = options.icon || defaultIcon;
    const showCancel = options.showCancel !== false;
    const confirmText = options.confirmText || (showCancel ? "Confirm" : "OK");
    const cancelText = options.cancelText || "Cancel";

    this.appModalOverlay.innerHTML = `
      <div class="app-modal-container">
        <div class="modal-header-row ${variant}">
          <i class="bi ${iconClass}"></i>
          <span>${options.title}</span>
        </div>
        <div class="modal-body-text">
          ${options.messageHtml}
        </div>
        <div class="modal-btn-row">
          ${showCancel ? `<button class="btn-modal-cancel" id="btn-modal-cancel">${cancelText}</button>` : ""}
          <button class="btn-modal-confirm ${options.confirmDanger ? "danger" : ""}" id="btn-modal-confirm">
            ${confirmText}
          </button>
        </div>
      </div>
    `;

    document.getElementById("btn-modal-cancel")?.addEventListener("click", () => {
      this.hideModal();
      options.onCancel?.();
    });

    document.getElementById("btn-modal-confirm")?.addEventListener("click", () => {
      this.hideModal();
      options.onConfirm?.();
    });

    this.appModalOverlay.style.display = "flex";

    // Auto focus the primary confirm button
    const confirmBtn = document.getElementById("btn-modal-confirm");
    confirmBtn?.focus();
  }

  showAlert(title: string, message: string, variant: ModalVariant = "info"): Promise<void> {
    return new Promise((resolve) => {
      const sanitized = message
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "<br>");

      this.showModal({
        title,
        variant,
        messageHtml: sanitized,
        confirmText: "OK",
        showCancel: false,
        onConfirm: () => resolve(),
        onCancel: () => resolve(),
      });
    });
  }

  showConfirm(
    title: string,
    message: string,
    confirmText = "Confirm",
    isDanger = false,
    variant: ModalVariant = isDanger ? "warning" : "info"
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const sanitized = message
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "<br>");

      this.showModal({
        title,
        variant,
        messageHtml: sanitized,
        confirmText,
        confirmDanger: isDanger,
        showCancel: true,
        cancelText: "Cancel",
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }

  hideModal() {
    if (this.appModalOverlay) {
      this.appModalOverlay.style.display = "none";
      this.appModalOverlay.innerHTML = "";
    }
  }

  confirmRemoveMedia(asset: MediaAsset) {
    let usageCount = 0;
    if (this.project) {
      for (const t of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
        for (const c of t.clips) {
          if (c.media_id === asset.id) usageCount++;
        }
      }
    }

    if (usageCount > 0) {
      this.showModal({
        title: "Warning: File In Use on Timeline",
        isWarning: true,
        messageHtml: `
          <div class="modal-warning-card">
            <div class="modal-warning-row">
              <span class="modal-filename-tag">${asset.file_name}</span> is currently used in <strong>${usageCount} clip(s)</strong> on the timeline.
            </div>
            <div class="modal-warning-impact">
              <i class="bi bi-trash3-fill"></i>
              <span>Removing it will <strong>delete all associated timeline clips</strong>.</span>
            </div>
          </div>
          <div class="modal-warning-question">
            <span>Do you want to proceed?</span>
            <span class="modal-undo-badge">Can be undone with Ctrl+Z</span>
          </div>
        `,
        confirmText: "Remove & Delete Clips",
        confirmDanger: true,
        onConfirm: async () => {
          try {
            await invoke("remove_media_asset", { mediaId: asset.id });
            this.mediaOrder = this.mediaOrder.filter((id) => id !== asset.id);
            this.videoElements.delete(asset.id);
            this.imageElements.delete(asset.id);
            await this.fetchProject();
          } catch (err) {
            console.error("Failed to remove media asset:", err);
          }
        },
      });
    } else {
      this.showModal({
        title: "Remove Media Asset",
        isWarning: false,
        messageHtml: `
          <div class="modal-info-card">
            Remove <span class="modal-filename-tag">${asset.file_name}</span> from the project media library?
          </div>
          <div class="modal-sub-hint">
            <i class="bi bi-info-circle"></i>
            <span>The original source file on disk will NOT be deleted.</span>
          </div>
        `,
        confirmText: "Remove Media",
        confirmDanger: false,
        onConfirm: async () => {
          try {
            await invoke("remove_media_asset", { mediaId: asset.id });
            this.mediaOrder = this.mediaOrder.filter((id) => id !== asset.id);
            this.videoElements.delete(asset.id);
            this.imageElements.delete(asset.id);
            await this.fetchProject();
          } catch (err) {
            console.error("Failed to remove media asset:", err);
          }
        },
      });
    }
  }

  showContextMenu(e: MouseEvent, items: ContextMenuItem[]) {
    if (!this.customContextMenu) return;
    this.customContextMenu.innerHTML = "";

    for (const item of items) {
      if (item.header) {
        const headerEl = document.createElement("div");
        headerEl.className = "context-menu-header";
        headerEl.textContent = item.header;
        this.customContextMenu.appendChild(headerEl);
      } else if (item.divider) {
        const divEl = document.createElement("div");
        divEl.className = "context-menu-divider";
        this.customContextMenu.appendChild(divEl);
      } else {
        const row = document.createElement("div");
        row.className = `context-menu-item ${item.danger ? "danger" : ""} ${item.disabled ? "disabled" : ""}`;

        const leftGroup = document.createElement("div");
        leftGroup.className = "context-menu-label-group";
        if (item.icon) {
          leftGroup.innerHTML = `<i class="bi ${item.icon} context-menu-icon"></i> <span>${item.label || ""}</span>`;
        } else {
          leftGroup.innerHTML = `<span>${item.label || ""}</span>`;
        }

        row.appendChild(leftGroup);

        if (item.shortcut) {
          const sc = document.createElement("span");
          sc.className = "context-menu-shortcut";
          sc.textContent = item.shortcut;
          row.appendChild(sc);
        }

        if (!item.disabled && item.action) {
          row.addEventListener("click", (evt) => {
            evt.stopPropagation();
            this.hideContextMenu();
            item.action!();
          });
        }

        this.customContextMenu.appendChild(row);
      }
    }

    this.customContextMenu.style.display = "block";
    const menuWidth = 220;
    const menuHeight = this.customContextMenu.offsetHeight || 260;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);

    this.customContextMenu.style.left = `${Math.max(8, x)}px`;
    this.customContextMenu.style.top = `${Math.max(8, y)}px`;
  }

  hideContextMenu() {
    if (this.customContextMenu) {
      this.customContextMenu.style.display = "none";
    }
  }

  handleGlobalContextMenu(e: MouseEvent) {
    e.preventDefault();
    const target = e.target as HTMLElement;

    // 1. Attached audio clip on timeline
    const attachedAudioEl = target.closest(".timeline-clip.attached-audio") as HTMLElement | null;
    if (attachedAudioEl) {
      this.showAttachedAudioContextMenu(e, attachedAudioEl);
      return;
    }

    // 2. Regular timeline clip
    const clipEl = target.closest(".timeline-clip") as HTMLElement | null;
    if (clipEl) {
      this.showClipContextMenu(e, clipEl);
      return;
    }

    // 3. Timeline gap
    const gapEl = target.closest(".timeline-gap") as HTMLElement | null;
    if (gapEl) {
      this.showGapContextMenu(e, gapEl);
      return;
    }

    // 4. Marker Pin on ruler
    const markerPin = target.closest(".timeline-marker-pin") as HTMLElement | null;
    if (markerPin) {
      const markerId = markerPin.dataset.markerId;
      const marker = this.project?.markers?.find((m) => m.id === markerId);
      if (marker) {
        this.showMarkerContextMenu(e, marker);
        return;
      }
    }

    // 5. Time ruler
    const rulerEl = target.closest(".time-ruler");
    if (rulerEl) {
      this.showRulerContextMenu(e);
      return;
    }

    // 6. Timeline lane or timeline content/scroll area
    const laneEl = target.closest(".track-lane") as HTMLElement | null;
    const inTimelineArea = target.closest("#timeline-content-area") || target.closest("#timeline-scroll-area");
    if (laneEl || inTimelineArea) {
      this.showTimelineAreaContextMenu(e, laneEl);
      return;
    }

    // 6. Media item in media library
    const mediaItemEl = target.closest(".media-item") as HTMLElement | null;
    if (mediaItemEl) {
      const assetId = mediaItemEl.dataset.assetId;
      if (assetId) {
        this.showMediaItemContextMenu(e, assetId);
        return;
      }
    }

    // 7. Media library empty area
    const mediaBinEl = target.closest(".media-bin") || target.closest("#media-list");
    if (mediaBinEl) {
      this.showMediaBinContextMenu(e);
      return;
    }

    // 8. Video monitor screen
    const monitorEl = target.closest(".monitor-panel") || target.closest(".monitor-screen");
    if (monitorEl) {
      this.showMonitorContextMenu(e);
      return;
    }

    // 9. General fallback
    this.showFallbackContextMenu(e);
  }

  showAttachedAudioContextMenu(e: MouseEvent, attachedAudioEl: HTMLElement) {
    const parentVideoId = attachedAudioEl.dataset.parentVideoClipId;
    if (!parentVideoId || !this.project) return;

    let parentClip: Clip | null = null;
    for (const t of this.project.timeline.video_tracks) {
      const c = t.clips.find((item) => item.id === parentVideoId);
      if (c) {
        parentClip = c;
        break;
      }
    }
    const media = parentClip ? this.project.media_pool[parentClip.media_id] : null;

    this.showContextMenu(e, [
      { header: `Attached Audio: ${media?.file_name || "Audio"}` },
      {
        icon: "bi-music-note-beamed",
        label: "Separate Audio Track",
        action: () => this.separateAudioSelected(parentVideoId),
      },
      {
        icon: "bi-cursor",
        label: "Select Parent Video",
        action: () => {
          this.selectedClipIds.clear();
          this.selectedClipIds.add(parentVideoId);
          this.renderTimeline();
          this.renderInspector();
        },
      },
      { divider: true },
      {
        icon: "bi-backspace",
        label: "Ripple Delete",
        shortcut: "Shift+Del",
        danger: true,
        action: () => {
          this.selectedClipIds.clear();
          this.selectedClipIds.add(parentVideoId);
          this.rippleDeleteSelectedClips();
        },
      },
      {
        icon: "bi-trash",
        label: "Delete Video & Audio",
        shortcut: "Del",
        danger: true,
        action: () => {
          this.selectedClipIds.clear();
          this.selectedClipIds.add(parentVideoId);
          this.deleteSelectedClips();
        },
      },
    ]);
  }

  showClipContextMenu(e: MouseEvent, clipEl: HTMLElement) {
    const clipId = clipEl.dataset.clipId;
    if (!clipId || !this.project) return;

    if (!this.selectedClipIds.has(clipId)) {
      this.selectedClipIds.clear();
      this.selectedClipIds.add(clipId);
      this.renderTimeline();
      this.renderInspector();
    }

    let clip: Clip | null = null;
    let track: Track | null = null;
    for (const t of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
      const c = t.clips.find((item) => item.id === clipId);
      if (c) {
        clip = c;
        track = t;
        break;
      }
    }
    if (!clip || !track) return;

    const media = this.project.media_pool[clip.media_id];
    const canSplit = this.playhead > clip.timeline_in && this.playhead < clip.timeline_out;
    const isVideo = track.track_type === "Video" && media?.media_type === "Video";
    const canSeparate = isVideo && media?.has_audio && clip.linked_clip_id == null;

    const items: ContextMenuItem[] = [
      { header: `${clip.linked_clip_id != null ? "[Separated Audio] " : ""}${media?.file_name || "Clip"}` },
      {
        icon: "bi-scissors",
        label: "Cut Here",
        shortcut: "Ctrl+K / C",
        disabled: !canSplit,
        action: () => this.splitClipAtPlayhead(clip!.id),
      },
      {
        icon: "bi-backspace",
        label: "Ripple Delete",
        shortcut: "Shift+Del",
        danger: true,
        action: () => this.rippleDeleteSelectedClips(),
      },
      {
        icon: "bi-trash",
        label: "Delete Clip",
        shortcut: "Del",
        danger: true,
        action: () => this.deleteSelectedClips(),
      },
      { divider: true },
    ];

    if (canSeparate) {
      items.push({
        icon: "bi-music-note-beamed",
        label: "Separate Audio",
        action: () => this.separateAudioSelected(clip!.id),
      });
    }

    if (isVideo && media?.has_audio && clip.linked_clip_id != null) {
      items.push({
        icon: "bi-arrow-counterclockwise",
        label: "Restore Audio",
        action: () => this.restoreClipAudio(clip!.id),
      });
    }

    items.push({
      icon: "bi-copy",
      label: "Duplicate Clip",
      action: () => this.duplicateClip(clip!.id),
    });

    items.push({
      icon: clip.enabled ? "bi-eye-slash" : "bi-eye",
      label: clip.enabled ? "Disable Clip" : "Enable Clip",
      shortcut: "Shift+E",
      action: () => this.toggleClipEnabled(clip!.id),
    });

    if (track.track_type === "Video") {
      items.push({
        icon: "bi-aspect-ratio",
        label: "Reset Transform",
        shortcut: "Alt+R",
        action: () => this.resetClipTransform(clip!),
      });
    }

    items.push({ divider: true });
    items.push({
      icon: "bi-sliders",
      label: "Inspect Properties",
      action: () => this.renderInspector(),
    });

    this.showContextMenu(e, items);
  }

  showGapContextMenu(e: MouseEvent, gapEl: HTMLElement) {
    const trackId = gapEl.dataset.trackId;
    const gapStart = parseFloat(gapEl.dataset.gapStart || "0");
    const gapEnd = parseFloat(gapEl.dataset.gapEnd || "0");
    const dur = Math.max(0, gapEnd - gapStart);

    this.showContextMenu(e, [
      { header: `Gap (${dur.toFixed(2)}s)` },
      {
        icon: "bi-chevron-double-left",
        label: "Close Gap / Ripple Snap",
        action: async () => {
          await invoke("delete_gap", { trackId, gapStart, gapEnd });
          await this.fetchProject();
        },
      },
      {
        icon: "bi-geo-alt-fill",
        label: "Move Playhead to Gap Start",
        action: () => this.seek(gapStart),
      },
    ]);
  }

  showTimelineAreaContextMenu(e: MouseEvent, _laneEl: HTMLElement | null) {
    const contentRect = this.timelineContentArea.getBoundingClientRect();
    const cursorTime = Math.max(0, (e.clientX - contentRect.left) / this.pixelsPerSecond);

    this.showContextMenu(e, [
      { header: `Timeline (${this.formatTimecode(cursorTime)})` },
      {
        icon: "bi-geo-alt-fill",
        label: "Move Playhead Here",
        action: () => this.seek(cursorTime),
      },
      {
        icon: "bi-scissors",
        label: "Cut Here",
        shortcut: "Ctrl+K",
        action: () => this.splitClipAtPlayhead(),
      },
      {
        icon: "bi-layers-fill",
        label: "New Adjustment Layer at Playhead",
        shortcut: "Ctrl+Alt+A",
        action: () => this.addAdjustmentLayer(),
      },
      { divider: true },
      {
        icon: "bi-film",
        label: "Add Video Track",
        action: () => this.addTrack("video"),
      },
      {
        icon: "bi-music-note-beamed",
        label: "Add Audio Track",
        action: () => this.addTrack("audio"),
      },
      {
        icon: "bi-arrows-collapse",
        label: "Close All Gaps",
        action: () => this.closeAllGaps(),
      },
      { divider: true },
      {
        icon: "bi-zoom-in",
        label: "Zoom In",
        action: () => {
          this.pixelsPerSecond = Math.min(200, this.pixelsPerSecond + 15);
          this.zoomSlider.value = this.pixelsPerSecond.toString();
          this.zoomLabel.textContent = `${this.pixelsPerSecond}px/s`;
          this.renderTimeline();
          this.updatePlayheadPosition();
        },
      },
      {
        icon: "bi-zoom-out",
        label: "Zoom Out",
        action: () => {
          this.pixelsPerSecond = Math.max(10, this.pixelsPerSecond - 15);
          this.zoomSlider.value = this.pixelsPerSecond.toString();
          this.zoomLabel.textContent = `${this.pixelsPerSecond}px/s`;
          this.renderTimeline();
          this.updatePlayheadPosition();
        },
      },
    ]);
  }

  showRulerContextMenu(e: MouseEvent) {
    const contentRect = this.timelineContentArea.getBoundingClientRect();
    const cursorTime = Math.max(0, (e.clientX - contentRect.left) / this.pixelsPerSecond);

    const items: ContextMenuItem[] = [
      { header: `Time Ruler (${this.formatTimecode(cursorTime)})` },
      {
        icon: "bi-geo-alt-fill",
        label: "Jump Playhead Here",
        action: () => this.seek(cursorTime),
      },
      {
        icon: this.isPlaying ? "bi-pause-fill" : "bi-play-fill",
        label: this.isPlaying ? "Pause" : "Play",
        shortcut: "Space",
        action: () => this.togglePlayback(),
      },
      { divider: true },
      {
        icon: "bi-box-arrow-in-right",
        label: "Mark In",
        shortcut: "I",
        action: () => this.setMarkIn(cursorTime),
      },
      {
        icon: "bi-box-arrow-in-left",
        label: "Mark Out",
        shortcut: "O",
        action: () => this.setMarkOut(cursorTime),
      },
      {
        icon: "bi-x-circle",
        label: "Clear In/Out Range",
        shortcut: "Alt+X",
        disabled: this.markIn === null && this.markOut === null,
        action: () => this.clearInOut(),
      },
      { divider: true },
      {
        icon: "bi-geo-alt-fill",
        label: "Add Marker Here",
        shortcut: "M",
        action: () => this.promptEditMarker(undefined, cursorTime),
      },
    ];

    if (this.project?.markers && this.project.markers.length > 0) {
      items.push({
        icon: "bi-trash",
        label: `Clear All Markers (${this.project.markers.length})`,
        danger: true,
        action: () => this.clearAllMarkers(),
      });
    }

    items.push({ divider: true });
    items.push({
      icon: "bi-aspect-ratio",
      label: "Reset Zoom (40px/s)",
      action: () => {
        this.pixelsPerSecond = 40;
        this.zoomSlider.value = "40";
        this.zoomLabel.textContent = "40px/s";
        this.renderTimeline();
        this.updatePlayheadPosition();
      },
    });

    this.showContextMenu(e, items);
  }

  showMediaItemContextMenu(e: MouseEvent, assetId: string) {
    const asset = this.project?.media_pool[assetId];
    if (!asset) return;

    let usageCount = 0;
    if (this.project) {
      for (const t of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
        for (const c of t.clips) {
          if (c.media_id === asset.id) usageCount++;
        }
      }
    }

    this.showContextMenu(e, [
      { header: `${asset.file_name} (${usageCount > 0 ? `${usageCount} on timeline` : "Unused"})` },
      {
        icon: "bi-play-circle",
        label: "Preview in Monitor",
        action: () => this.switchMonitorMode("source", asset),
      },
      {
        icon: "bi-plus-lg",
        label: "Add to Timeline at Playhead",
        action: () => this.addMediaToTimeline(asset),
      },
      { divider: true },
      {
        icon: "bi-trash",
        label: usageCount > 0 ? "Remove from Project (In Use)..." : "Remove from Project...",
        danger: true,
        action: () => this.confirmRemoveMedia(asset),
      },
    ]);
  }

  showMediaBinContextMenu(e: MouseEvent) {
    this.showContextMenu(e, [
      { header: "Media Library" },
      {
        icon: "bi-folder-plus",
        label: "Import Media Files...",
        shortcut: "Ctrl+I",
        action: () => this.importMediaDialog(),
      },
      {
        icon: "bi-layers-fill",
        label: "New Adjustment Layer in Library (5s)",
        shortcut: "Ctrl+Alt+A",
        action: () => this.createAdjustmentLayerAsset(),
      },
      {
        icon: "bi-plus-square",
        label: "Add Adjustment Layer at Playhead (5s)",
        action: () => this.addAdjustmentLayer(5.0),
      },
      { divider: true },
      {
        icon: "bi-grid-fill",
        label: "Grid View (Thumbnails)",
        action: () => {
          this.mediaViewMode = "grid";
          this.btnMediaGrid?.classList.add("active");
          this.btnMediaList?.classList.remove("active");
          this.renderMediaBin();
        },
      },
      {
        icon: "bi-list-ul",
        label: "List View (Compact)",
        action: () => {
          this.mediaViewMode = "list";
          this.btnMediaList?.classList.add("active");
          this.btnMediaGrid?.classList.remove("active");
          this.renderMediaBin();
        },
      },
    ]);
  }

  showMonitorContextMenu(e: MouseEvent) {
    this.showContextMenu(e, [
      { header: `Monitor: ${this.previewMode === "source" ? "Source Preview" : "Program (Timeline)"}` },
      {
        icon: this.isPlaying ? "bi-pause-fill" : "bi-play-fill",
        label: this.isPlaying ? "Pause" : "Play",
        shortcut: "Space",
        action: () => this.togglePlayback(),
      },
      {
        icon: "bi-chevron-right",
        label: "Step 1 Frame Forward",
        shortcut: "Right",
        action: () => this.stepFrame(1),
      },
      {
        icon: "bi-chevron-left",
        label: "Step 1 Frame Backward",
        shortcut: "Left",
        action: () => this.stepFrame(-1),
      },
      { divider: true },
      {
        icon: "bi-display",
        label: "Switch to Program Monitor",
        action: () => this.switchMonitorMode("program"),
      },
    ]);
  }

  showFallbackContextMenu(e: MouseEvent) {
    this.showContextMenu(e, [
      { header: "Quick Actions" },
      {
        icon: "bi-arrow-counterclockwise",
        label: "Undo",
        shortcut: "Ctrl+Z",
        action: () => this.undo(),
      },
      {
        icon: "bi-arrow-clockwise",
        label: "Redo",
        shortcut: "Ctrl+Y",
        action: () => this.redo(),
      },
      { divider: true },
      {
        icon: "bi-folder-plus",
        label: "Import Media...",
        shortcut: "Ctrl+I",
        action: () => this.importMediaDialog(),
      },
      {
        icon: "bi-box-arrow-up-right",
        label: "Export Video...",
        shortcut: "Ctrl+E",
        action: () => this.exportVideo(),
      },
    ]);
  }

  switchMonitorMode(mode: "program" | "source", asset?: MediaAsset) {
    this.previewMode = mode;
    if (mode === "source" && asset) {
      this.previewSourceAsset = asset;
      this.sourcePlayhead = 0;
      this.monitorBadge.textContent = `SOURCE: ${asset.file_name}`;
      this.monitorBadge.className = "monitor-badge source";
    } else {
      this.previewSourceAsset = null;
      this.monitorBadge.textContent = "PROGRAM";
      this.monitorBadge.className = "monitor-badge program";
    }
    this.renderCurrentFrame();
  }

  async fetchProject() {
    try {
      this.project = await invoke<Project>("get_project");
      const titleEl = document.getElementById("project-title");
      const titlebarNameEl = document.getElementById("titlebar-project-name");
      const titlebarBadgeEl = document.getElementById("titlebar-format-badge");
      if (this.project) {
        if (titleEl) titleEl.textContent = this.project.name;
        if (titlebarNameEl) titlebarNameEl.textContent = this.project.name;
        if (titlebarBadgeEl) titlebarBadgeEl.textContent = `${this.project.height}p ${this.project.fps}fps`;
        document.title = `${this.project.name} - Axion Studio`;
        const poolKeys = Object.keys(this.project.media_pool);
        const prevCount = this.mediaOrder.length;
        this.mediaOrder = this.mediaOrder.filter((id) => poolKeys.includes(id));
        let mediaAddedOrRemoved = this.mediaOrder.length !== prevCount;
        for (const k of poolKeys) {
          if (!this.mediaOrder.includes(k)) {
            this.mediaOrder.push(k);
            mediaAddedOrRemoved = true;
          }
        }
        if (mediaAddedOrRemoved) {
          this.sortMediaAlphabetically();
        }
      }
      this.cacheMediaElements();
      this.renderMediaBin();
      this.renderTimeline();
      this.renderInspector();
      this.seek(this.playhead);
    } catch (err) {
      console.error("Failed to get project:", err);
    }
  }

  sortMediaAlphabetically() {
    if (!this.project) return;
    this.mediaOrder.sort((a, b) => {
      const nameA = this.project?.media_pool[a]?.file_name.toLowerCase() || "";
      const nameB = this.project?.media_pool[b]?.file_name.toLowerCase() || "";
      return nameA.localeCompare(nameB);
    });
    this.renderMediaBin();
  }

  reorderMediaItem(draggedId: string, targetId: string, isBefore: boolean) {
    const fromIdx = this.mediaOrder.indexOf(draggedId);
    if (fromIdx === -1) return;
    this.mediaOrder.splice(fromIdx, 1);
    const toIdx = this.mediaOrder.indexOf(targetId);
    if (toIdx === -1) {
      this.mediaOrder.push(draggedId);
    } else {
      this.mediaOrder.splice(isBefore ? toIdx : toIdx + 1, 0, draggedId);
    }
    this.renderMediaBin();
  }

  cacheMediaElements() {
    if (!this.project) return;

    for (const asset of Object.values(this.project.media_pool)) {
      const fileUrl = convertFileSrc(asset.original_path);

      if (asset.media_type === "Video") {
        if (!this.videoElements.has(asset.id)) {
          const video = document.createElement("video");
          video.src = fileUrl;
          video.muted = true; // ALWAYS MUTED: decodes video frames exclusively for canvas rendering
          video.defaultMuted = true;
          video.preload = "auto";
          video.crossOrigin = "anonymous";
          video.onloadedmetadata = () => {
            if (video.duration && Math.abs(asset.duration_seconds - video.duration) > 0.5) {
              invoke("update_media_metadata", {
                mediaId: asset.id,
                duration: video.duration,
                width: video.videoWidth || asset.width || 1920,
                height: video.videoHeight || asset.height || 1080,
                hasAudio: true,
              }).then(() => this.fetchProject());
            }
          };

          // High-performance video seek synchronization: immediately fulfill pending seeks or re-render frame
          video.addEventListener("seeked", () => {
            const pendingTime = this.pendingVideoSeeks.get(asset.id);
            if (pendingTime !== undefined) {
              this.pendingVideoSeeks.delete(asset.id);
              const fps = this.project?.fps || 30.0;
              const frameThreshold = 0.5 / fps;
              if (Math.abs(video.currentTime - pendingTime) > frameThreshold) {
                video.currentTime = pendingTime;
                return;
              }
            }
            if (!this.isPlaying) {
              this.renderCurrentFrame(this.isScrubbing);
            }
          });

          this.hiddenMediaCache.appendChild(video);
          this.videoElements.set(asset.id, video);
        }
      } else if (asset.media_type === "Audio") {
        // Audio metadata probing if needed
        const testAudio = document.createElement("audio");
        testAudio.src = fileUrl;
        testAudio.preload = "metadata";
        testAudio.onloadedmetadata = () => {
          if (testAudio.duration && Math.abs(asset.duration_seconds - testAudio.duration) > 0.5) {
            invoke("update_media_metadata", {
              mediaId: asset.id,
              duration: testAudio.duration,
              width: null,
              height: null,
              hasAudio: true,
            }).then(() => this.fetchProject());
          }
        };
      } else if (asset.media_type === "Image") {
        if (!this.imageElements.has(asset.id)) {
          const img = document.createElement("img");
          img.src = fileUrl;
          this.hiddenMediaCache.appendChild(img);
          this.imageElements.set(asset.id, img);
        }
      }
    }

    // Clean up stale clip audio elements if clips were deleted
    const validClipIds = new Set<string>();
    for (const t of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
      for (const c of t.clips) {
        validClipIds.add(c.id);
      }
    }
    for (const [clipId, audio] of this.clipAudioElements) {
      if (!validClipIds.has(clipId)) {
        if (!audio.paused) audio.pause();
        audio.src = "";
        this.clipAudioElements.delete(clipId);
      }
    }
  }

  async importMediaDialog() {
    try {
      const imported = await invoke<MediaAsset[]>("pick_and_import_media");
      if (imported && imported.length > 0) {
        await this.fetchProject();
      }
    } catch (err) {
      console.error("Import error:", err);
    }
  }

  renderMediaBin() {
    if (!this.project) return;
    this.mediaListContainer.className = `media-list-container ${this.mediaViewMode}`;
    this.mediaListContainer.innerHTML = "";

    if (this.mediaOrder.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-notice";
      empty.textContent = "No media imported yet.";
      this.mediaListContainer.appendChild(empty);
      return;
    }

    const isGrid = this.mediaViewMode === "grid";

    for (const assetId of this.mediaOrder) {
      const asset = this.project.media_pool[assetId];
      if (!asset) continue;

      // Count clips currently referencing this media asset on the timeline
      let usageCount = 0;
      for (const t of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
        for (const c of t.clips) {
          if (c.media_id === asset.id) usageCount++;
        }
      }

      const fileUrl = convertFileSrc(asset.original_path);
      const item = document.createElement("div");
      item.className = `media-item ${isGrid ? "grid-card" : "list-row"}`;
      item.dataset.assetId = asset.id;

      const sizeMB = (asset.file_size_bytes / (1024 * 1024)).toFixed(1);
      const durationDisplaySec =
        asset.media_type === "Adjustment" || asset.media_type === "Image"
          ? asset.duration_seconds > 0 && asset.duration_seconds !== 3600.0
            ? asset.duration_seconds
            : 5.0
          : asset.duration_seconds;
      const durationFmt = this.formatTimecode(durationDisplaySec);
      const sizeDisplay = asset.media_type === "Adjustment" ? "Layer" : `${sizeMB} MB`;

      if (isGrid) {
        let thumbContent = "";
        if (asset.media_type === "Video") {
          thumbContent = `<video class="media-thumb-preview" src="${fileUrl}#t=0.5" preload="metadata" muted playsinline></video>`;
        } else if (asset.media_type === "Image") {
          thumbContent = `<img class="media-thumb-preview" src="${fileUrl}" alt="${asset.file_name}" />`;
        } else if (asset.media_type === "Adjustment") {
          thumbContent = `<i class="bi bi-layers-fill media-thumb-icon" style="color: #818cf8; font-size: 32px;"></i>`;
        } else {
          thumbContent = `<i class="bi bi-music-note-beamed media-thumb-icon"></i>`;
        }

        const typeBadgeText =
          asset.media_type === "Video"
            ? "VID"
            : asset.media_type === "Audio"
            ? "AUD"
            : asset.media_type === "Adjustment"
            ? "ADJ"
            : "IMG";

        item.innerHTML = `
          <div class="media-thumb-container">
            ${thumbContent}
            <span class="media-thumb-type-badge ${asset.media_type.toLowerCase()}">${typeBadgeText}</span>
            <span class="media-thumb-duration">${durationFmt}</span>
          </div>
          <div class="media-meta">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px;">
              <div class="media-title" title="${asset.file_name}">${asset.file_name}</div>
              <button class="media-remove-btn" title="Remove from project" data-action="remove" draggable="false">
                <i class="bi bi-trash"></i>
              </button>
            </div>
            <div class="media-details" style="display: flex; align-items: center; justify-content: space-between; margin-top: 4px;">
              <span>${sizeDisplay}</span>
              <span class="media-usage-badge ${usageCount > 0 ? "in-use" : "unused"}" title="${usageCount > 0 ? `Used in ${usageCount} clip(s) on timeline` : "Not used in timeline"}">
                <i class="bi ${usageCount > 0 ? "bi-layers-fill" : "bi-circle"}"></i>
                ${usageCount > 0 ? "In Timeline" : "Unused"}
              </span>
            </div>
          </div>
          <button class="media-add-btn" title="Add to Timeline at Playhead (5s)" data-action="add" draggable="false">
            <i class="bi bi-plus"></i> Add
          </button>
        `;
      } else {
        const iconClass =
          asset.media_type === "Video"
            ? "bi-film video"
            : asset.media_type === "Audio"
            ? "bi-music-note-beamed audio"
            : asset.media_type === "Adjustment"
            ? "bi-layers-fill adjustment"
            : "bi-image image";

        item.innerHTML = `
          <i class="bi bi-grip-vertical media-drag-grip" title="Drag to reorder or drag onto timeline"></i>
          <div class="media-icon ${asset.media_type.toLowerCase()}">
            <i class="bi ${iconClass}"></i>
          </div>
          <div class="media-meta">
            <div class="media-title" title="${asset.file_name}">${asset.file_name}</div>
            <div class="media-details">
              <span>${durationFmt}</span>
              <span>${sizeDisplay}</span>
              <span class="media-usage-badge ${usageCount > 0 ? "in-use" : "unused"}" title="${usageCount > 0 ? `Used in ${usageCount} clip(s) on timeline` : "Not used in timeline"}">
                <i class="bi ${usageCount > 0 ? "bi-layers-fill" : "bi-circle"}"></i>
                ${usageCount > 0 ? "In Timeline" : "Unused"}
              </span>
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 4px; margin-left: auto;">
            <button class="media-add-btn" title="Add to Timeline at Playhead (5s)" data-action="add" draggable="false">
              <i class="bi bi-plus"></i> Add
            </button>
            <button class="media-remove-btn" title="Remove from project" data-action="remove" draggable="false">
              <i class="bi bi-trash"></i>
            </button>
          </div>
        `;
      }

      let hasDragged = false;

      // Clicking anywhere on the card/item triggers preview in monitor
      item.addEventListener("click", () => {
        if (hasDragged) return;
        this.switchMonitorMode("source", asset);
      });

      // Quick add button
      const addBtn = item.querySelector('[data-action="add"]');
      addBtn?.addEventListener("mousedown", (e) => e.stopPropagation());
      addBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.addMediaToTimeline(asset);
      });

      // Remove from project button with warning/confirmation
      const removeBtn = item.querySelector('[data-action="remove"]');
      removeBtn?.addEventListener("mousedown", (e) => e.stopPropagation());
      removeBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.confirmRemoveMedia(asset);
      });

      // Unified Pointer-based Drag & Drop onto Timeline and Reorder
      item.addEventListener("mousedown", (e) => {
        this.initMediaAssetDrag(e, asset);
      });

      this.mediaListContainer.appendChild(item);
    }
  }

  async addMediaToTimeline(asset: MediaAsset) {
    if (!this.project) return;

    let targetTrack: Track | undefined;
    if (asset.media_type === "Audio") {
      targetTrack = this.project.timeline.audio_tracks[0];
    } else {
      targetTrack =
        this.project.timeline.video_tracks.find((t) => t.name.includes("V1")) ||
        this.project.timeline.video_tracks[0];
    }

    if (!targetTrack) {
      await this.showAlert("No Suitable Track", "No suitable track found. Please add a track first.", "warning");
      return;
    }

    let insertTime = this.playhead;
    if (targetTrack.clips.length > 0) {
      const lastClip = targetTrack.clips[targetTrack.clips.length - 1];
      if (insertTime < lastClip.timeline_out) {
        insertTime = lastClip.timeline_out;
      }
    }

    const duration =
      asset.media_type === "Adjustment" || asset.media_type === "Image"
        ? asset.duration_seconds > 0 && asset.duration_seconds !== 3600.0
          ? asset.duration_seconds
          : 5.0
        : asset.duration_seconds;

    try {
      await invoke("add_clip", {
        trackId: targetTrack.id,
        mediaId: asset.id,
        timelineIn: insertTime,
        duration: duration,
      });
      await this.fetchProject();
    } catch (err) {
      await this.showAlert("Add Clip Failed", `Could not add clip: ${err}`, "error");
    }
  }

  quickResizeSync() {
    const mainLayout = document.getElementById("app-main-layout") || (document.querySelector(".workspace") as HTMLElement | null);
    if (mainLayout) {
      const containerWidth = mainLayout.clientWidth;
      const colLeft = document.getElementById("col-left");
      const colRight = document.getElementById("col-right");
      if (colLeft && colRight && containerWidth > 0) {
        const leftW = colLeft.getBoundingClientRect().width;
        const rightW = colRight.getBoundingClientRect().width;
        const minCenter = 300;
        const maxRight = Math.max(280, containerWidth - leftW - minCenter - 14);
        if (rightW > maxRight) {
          document.documentElement.style.setProperty("--col-right-width", `${maxRight}px`);
        }
      }
    }

    if (!this.timelineScrollArea || !this.rulerCanvas || !this.timelineContentArea) return;
    const scrollAreaWidth = this.timelineScrollArea.clientWidth;
    const currentWidth = parseFloat(this.timelineContentArea.style.width || "0");
    if (scrollAreaWidth > currentWidth) {
      const totalWidth = Math.ceil(scrollAreaWidth);
      this.timelineContentArea.style.width = `${totalWidth}px`;
      const dpr = window.devicePixelRatio || 1;
      this.rulerCanvas.width = Math.round(totalWidth * dpr);
      this.rulerCanvas.height = Math.round(24 * dpr);
      this.rulerCanvas.style.width = `${totalWidth}px`;
      this.rulerCanvas.style.height = `24px`;
      this.renderRuler(totalWidth);
    }
  }

  renderTimeline() {
    if (!this.project) return;

    const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];

    let maxClipTime = 0;
    for (const track of allTracks) {
      for (const clip of track.clips) {
        if (clip.timeline_out > maxClipTime) maxClipTime = clip.timeline_out;
      }
    }
    if (this.project.subtitles) {
      for (const sub of this.project.subtitles) {
        if (sub.end > maxClipTime) maxClipTime = sub.end;
      }
    }

    const scrollAreaWidth = this.timelineScrollArea ? this.timelineScrollArea.clientWidth : 1200;
    const contentWidth = Math.max(scrollAreaWidth, Math.ceil(Math.max(10.0, maxClipTime) * this.pixelsPerSecond + 800));
    const totalWidth = Math.ceil(contentWidth);
    this.timelineContentArea.style.width = `${totalWidth}px`;
    const dpr = window.devicePixelRatio || 1;
    this.rulerCanvas.width = Math.round(totalWidth * dpr);
    this.rulerCanvas.height = Math.round(24 * dpr);
    this.rulerCanvas.style.width = `${totalWidth}px`;
    this.rulerCanvas.style.height = `24px`;

    this.renderRuler(totalWidth);
    this.updateInOutVisuals();
    this.renderMarkers();
    this.renderTrackHeaders(allTracks);
    this.renderTrackLanes(allTracks);

    const displayDuration = this.markIn !== null && this.markOut !== null && this.markOut > this.markIn
      ? (this.markOut - this.markIn)
      : maxClipTime;
    this.timecodeDuration.textContent = `/ ${this.formatTimecode(displayDuration)}`;
  }

  renderRuler(width: number) {
    const ctx = this.rulerCtx;
    const dpr = window.devicePixelRatio || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, 24);

    const comp = getComputedStyle(document.documentElement);
    const bg = comp.getPropertyValue("--bg-header").trim() || "#101216";
    const border = comp.getPropertyValue("--border-strong").trim() || "#2c313c";
    const text = comp.getPropertyValue("--text-muted").trim() || "#8c95a6";
    const fontSans = comp.getPropertyValue("--font-sans").trim() || "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, 24);

    ctx.strokeStyle = border;
    ctx.fillStyle = text;
    ctx.font = `600 10px ${fontSans}`;
    ctx.textBaseline = "alphabetic";
    ctx.lineWidth = 1;

    // Subtle bottom ruler dividing line
    ctx.beginPath();
    ctx.moveTo(0, 23.5);
    ctx.lineTo(width, 23.5);
    ctx.stroke();

    const pps = this.pixelsPerSecond;
    let intervalSec = 1;
    if (pps < 25) intervalSec = 10;
    else if (pps < 45) intervalSec = 5;
    else if (pps < 85) intervalSec = 2;
    else intervalSec = 1;

    const totalSeconds = Math.ceil(width / pps) + 1;

    for (let s = 0; s <= totalSeconds; s++) {
      const x = Math.round(s * pps);

      if (s % intervalSec === 0) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 12);
        ctx.lineTo(x + 0.5, 23);
        ctx.stroke();

        const timeStr = `${s}s`;
        ctx.fillText(timeStr, x + 4, 11);
      } else {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 18);
        ctx.lineTo(x + 0.5, 23);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  renderTrackHeaders(tracks: Track[]) {
    this.trackHeadersContainer.innerHTML = "";

    // Dedicated Subtitle Track Header row
    const subHeader = document.createElement("div");
    subHeader.className = "track-header-row subtitle-track-header";
    const subCount = this.project?.subtitles?.length || 0;
    subHeader.innerHTML = `
      <div class="track-header-info">
        <span class="track-type-badge subtitle-badge" title="Subtitle / Captions Track">ST1</span>
        <span class="track-name" title="Timeline Captions & Subtitles Track">Captions</span>
        <span style="font-size: 10px; color: var(--text-faint); margin-left: 2px;">(${subCount})</span>
      </div>
      <div class="track-header-controls">
        <button class="btn-track-control" id="btn-track-add-sub" title="Add Subtitle Block at Playhead (Alt+C)">
          <i class="bi bi-plus-lg"></i>
        </button>
      </div>
    `;
    subHeader.querySelector("#btn-track-add-sub")?.addEventListener("click", () => this.addSubtitleAtPlayhead());
    this.trackHeadersContainer.appendChild(subHeader);

    for (const track of tracks) {
      const row = document.createElement("div");
      row.className = "track-header-row";

      const isVideo = track.track_type === "Video";
      const typeBadge = isVideo ? "video" : "audio";
      const eyeIcon = track.visible ? "bi-eye" : "bi-eye-slash";
      const muteIcon = track.muted ? "bi-volume-mute" : "bi-volume-up";

      // Parse prefix (e.g. "V1", "A2") and display name
      let prefix = isVideo ? "VID" : "AUD";
      let displayName = track.name;
      const colonIdx = track.name.indexOf(":");
      if (colonIdx !== -1) {
        prefix = track.name.slice(0, colonIdx).trim();
        displayName = track.name.slice(colonIdx + 1).trim();
      } else if (/^[VA]\d+/.test(track.name)) {
        const match = track.name.match(/^([VA]\d+)(.*)/);
        if (match) {
          prefix = match[1];
          displayName = match[2].trim() || prefix;
        }
      }

      row.innerHTML = `
        <div class="track-header-info">
          <span class="track-type-badge ${typeBadge}" title="Track Prefix">${prefix}</span>
          <span class="track-name" title="Double click or click pencil to rename track">${displayName}</span>
          <button class="btn-track-control" data-action="rename" title="Rename track" style="opacity: 0.6; width: 18px; height: 18px;">
            <i class="bi bi-pencil" style="font-size: 10px;"></i>
          </button>
        </div>
        <div class="track-header-controls">
          ${
            isVideo
              ? `<button class="btn-track-control ${track.visible ? "" : "hidden"}" data-action="vis" title="Toggle Visibility">
                  <i class="bi ${eyeIcon}"></i>
                </button>`
              : `<button class="btn-track-control ${track.muted ? "muted" : ""}" data-action="mute" title="Toggle Mute">
                  <i class="bi ${muteIcon}"></i>
                </button>`
          }
          <button class="btn-track-control" data-action="del" title="Delete Track">
            <i class="bi bi-x"></i>
          </button>
        </div>
      `;

      const startRename = () => {
        const nameSpan = row.querySelector(".track-name") as HTMLElement;
        if (!nameSpan || row.querySelector(".track-name-input")) return;

        const input = document.createElement("input");
        input.type = "text";
        input.className = "track-name-input";
        input.value = displayName === prefix ? "" : displayName;
        input.placeholder = prefix;

        let committed = false;
        const commit = async () => {
          if (committed) return;
          committed = true;
          const newName = input.value.trim();
          try {
            await invoke("rename_track", { trackId: track.id, newName });
            await this.fetchProject();
          } catch (err) {
            console.error("Rename track error:", err);
            this.renderTimeline();
          }
        };

        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            committed = true;
            this.renderTimeline();
          }
        });
        input.addEventListener("blur", () => {
          commit();
        });

        nameSpan.replaceWith(input);
        input.focus();
        input.select();
      };

      row.querySelector(".track-name")?.addEventListener("dblclick", startRename);
      row.querySelector('[data-action="rename"]')?.addEventListener("click", startRename);

      row.querySelector('[data-action="vis"]')?.addEventListener("click", async () => {
        await invoke("set_track_visibility", { trackId: track.id, visible: !track.visible });
        await this.fetchProject();
      });

      row.querySelector('[data-action="mute"]')?.addEventListener("click", async () => {
        await invoke("set_track_mute", { trackId: track.id, muted: !track.muted });
        await this.fetchProject();
      });

      row.querySelector('[data-action="del"]')?.addEventListener("click", async () => {
        const ok = await this.showConfirm(
          "Delete Track",
          `Delete track "${track.name}" and all its clips?`,
          "Delete Track",
          true,
          "warning"
        );
        if (ok) {
          await invoke("delete_track", { trackId: track.id });
          await this.fetchProject();
        }
      });

      this.trackHeadersContainer.appendChild(row);
    }
  }

  renderTrackLanes(tracks: Track[]) {
    this.trackLanesContainer.innerHTML = "";

    // Dedicated Subtitle Track Lane
    const subLane = document.createElement("div");
    subLane.className = "track-lane subtitle-lane";
    subLane.dataset.trackType = "Subtitle";

    if (this.project?.subtitles) {
      for (const sub of this.project.subtitles) {
        const subEl = document.createElement("div");
        subEl.className = "timeline-clip subtitle-clip";
        if (this.selectedSubtitleId === sub.id) {
          subEl.classList.add("selected");
        }
        subEl.dataset.subId = sub.id;

        const leftPx = sub.start * this.pixelsPerSecond;
        const widthPx = Math.max(16, (sub.end - sub.start) * this.pixelsPerSecond);
        subEl.style.left = `${leftPx}px`;
        subEl.style.width = `${widthPx}px`;

        const durationText = `${(sub.end - sub.start).toFixed(1)}s`;
        const textPreview = sub.text.trim() || "(Empty caption)";

        subEl.innerHTML = `
          <div class="trim-handle start" data-sub-handle="start"></div>
          <div class="clip-header-row">
            <span class="clip-title-text" title="${textPreview}">
              <i class="bi bi-chat-quote-fill" style="margin-right: 4px; font-size: 10px; color: #fef08a;"></i>
              ${textPreview}
            </span>
            <span class="clip-duration-badge">${durationText}</span>
          </div>
          <div class="trim-handle end" data-sub-handle="end"></div>
        `;

        // Subtitle clip interactions (select, razor cut, drag, trim)
        subEl.addEventListener("mousedown", (e) => {
          this.switchMonitorMode("program");
          const target = e.target as HTMLElement;
          if (target.dataset.subHandle) return; // Handled by trim listener

          if (this.activeTool === "razor") {
            e.stopPropagation();
            e.preventDefault();
            const contentRect = this.timelineContentArea.getBoundingClientRect();
            let splitTime = Math.max(0, (e.clientX - contentRect.left) / this.pixelsPerSecond);
            if (this.isSnapping) {
              const snapThreshold = 10 / this.pixelsPerSecond;
              const targets = this.collectSnapTargets();
              for (const tgt of targets) {
                if (Math.abs(splitTime - tgt) < snapThreshold) {
                  splitTime = tgt;
                  break;
                }
              }
            }
            if (splitTime > sub.start + 0.1 && splitTime < sub.end - 0.1) {
              this.splitSubtitle(sub.id, splitTime);
            }
            return;
          }

          // Select subtitle & switch left tab to captions
          this.selectedSubtitleId = sub.id;
          this.selectedClipIds.clear();
          this.switchLeftTab("subtitles");
          this.renderTimeline();
          this.renderSubtitlesPanel();

          setTimeout(() => {
            const card = document.querySelector(`.sub-card[data-sub-id="${sub.id}"]`);
            card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }, 50);

          // Subtitle position drag
          this.initSubtitleDrag(e, sub);
        });

        subEl.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          this.seek(sub.start);
        });

        // Trim handles
        subEl.querySelector('[data-sub-handle="start"]')?.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          this.initSubtitleTrimDrag(e as MouseEvent, sub, "start");
        });

        subEl.querySelector('[data-sub-handle="end"]')?.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          this.initSubtitleTrimDrag(e as MouseEvent, sub, "end");
        });

        subLane.appendChild(subEl);
      }
    }

    this.trackLanesContainer.appendChild(subLane);

    for (const track of tracks) {
      const lane = document.createElement("div");
      lane.className = "track-lane";
      lane.dataset.trackId = track.id;
      lane.dataset.trackType = track.track_type;

      const isAudioTrack = track.track_type === "Audio";
      const hasSeparatedClips = isAudioTrack && track.clips.some((c) => c.linked_clip_id != null);
      if (hasSeparatedClips) {
        lane.classList.add("has-separated");
      }

      // Identify true gaps between occupied intervals (including attached audio on audio tracks)
      const occupiedIntervals: { start: number; end: number }[] = [];
      for (const clip of track.clips) {
        occupiedIntervals.push({ start: clip.timeline_in, end: clip.timeline_out });
      }

      if (isAudioTrack && this.project) {
        const defaultAudioTrackId = this.project.timeline.audio_tracks[0]?.id;
        for (const vTrack of this.project.timeline.video_tracks) {
          for (const vClip of vTrack.clips) {
            const vMedia = this.project.media_pool[vClip.media_id];
            if (vMedia && vMedia.has_audio && vClip.linked_clip_id == null) {
              const assignedTrackId = vClip.assigned_audio_track_id || this.attachedAudioTrackMap.get(vClip.id) || defaultAudioTrackId;
              if (assignedTrackId === track.id) {
                occupiedIntervals.push({ start: vClip.timeline_in, end: vClip.timeline_out });
              }
            }
          }
        }
      }

      occupiedIntervals.sort((a, b) => a.start - b.start);
      const mergedIntervals: { start: number; end: number }[] = [];
      for (const interval of occupiedIntervals) {
        if (mergedIntervals.length === 0) {
          mergedIntervals.push({ ...interval });
        } else {
          const prev = mergedIntervals[mergedIntervals.length - 1];
          if (interval.start <= prev.end + 0.05) {
            prev.end = Math.max(prev.end, interval.end);
          } else {
            mergedIntervals.push({ ...interval });
          }
        }
      }

      let lastOut = 0.0;
      for (const interval of mergedIntervals) {
        if (interval.start - lastOut > 0.05) {
          const gapStart = lastOut;
          const gapEnd = interval.start;
          const gapLeftPx = gapStart * this.pixelsPerSecond;
          const gapWidthPx = (gapEnd - gapStart) * this.pixelsPerSecond;

          const gapEl = document.createElement("div");
          gapEl.className = "timeline-gap";
          gapEl.dataset.trackId = track.id;
          gapEl.dataset.gapStart = gapStart.toString();
          gapEl.dataset.gapEnd = gapEnd.toString();
          gapEl.style.left = `${gapLeftPx}px`;
          gapEl.style.width = `${gapWidthPx}px`;
          gapEl.title = `Blank space (${(gapEnd - gapStart).toFixed(2)}s). Click to delete/close gap`;
          gapEl.innerHTML = `<span class="gap-close-btn"><i class="bi bi-chevron-double-left"></i> Delete Gap</span>`;

          gapEl.addEventListener("click", async (e) => {
            e.stopPropagation();
            await invoke("delete_gap", {
              trackId: track.id,
              gapStart,
              gapEnd,
            });
            await this.fetchProject();
          });

          lane.appendChild(gapEl);
        }
        lastOut = interval.end;
      }

      // Render actual clips on this track
      for (const clip of track.clips) {
        const media = this.project?.media_pool[clip.media_id];
        const clipEl = document.createElement("div");

        const isAdjustment = clip.is_adjustment || media?.media_type === "Adjustment";
        const mediaTypeClass = isAdjustment ? "adjustment" : (media ? media.media_type.toLowerCase() : "video");
        clipEl.className = `timeline-clip ${mediaTypeClass}`;
        if (isAdjustment) {
          clipEl.classList.add("adjustment");
        }
        if (isAudioTrack && clip.linked_clip_id != null) {
          clipEl.classList.add("separated-audio");
        }
        clipEl.dataset.clipId = clip.id;
        if (!clip.enabled) clipEl.classList.add("disabled");
        if (this.selectedClipIds.has(clip.id)) clipEl.classList.add("selected");

        const leftPx = clip.timeline_in * this.pixelsPerSecond;
        const widthPx = Math.max(12, (clip.timeline_out - clip.timeline_in) * this.pixelsPerSecond);

        clipEl.style.left = `${leftPx}px`;
        clipEl.style.width = `${widthPx}px`;

        const clipTitle = isAdjustment ? "Adjustment Layer" : (media ? media.file_name : "Clip");
        const durationText = `${(clip.timeline_out - clip.timeline_in).toFixed(1)}s`;
        const badgeText = isAudioTrack && clip.linked_clip_id != null ? `[SEPARATED] ${durationText}` : durationText;
        const kfCount = clip.keyframes?.length || 0;
        const kfIndicator = kfCount > 0 ? `<span style="font-size: 9px; color: #38bdf8; margin-left: 4px; font-weight: 700;" title="${kfCount} keyframes">◆ ${kfCount}</span>` : "";

        clipEl.innerHTML = `
          <div class="trim-handle start" data-handle="start"></div>
          <div class="clip-header-row">
            <span class="clip-title-text" title="${clipTitle}">
              ${isAdjustment ? `<i class="bi bi-layers-fill" style="margin-right: 4px;"></i>` : isAudioTrack && clip.linked_clip_id != null ? `<i class="bi bi-music-note-beamed"></i> ` : ""}
              ${clipTitle}
              ${kfIndicator}
            </span>
            <span class="clip-duration-badge">${badgeText}</span>
          </div>
          ${
            media?.media_type === "Audio" || (isAudioTrack && clip.linked_clip_id != null)
              ? `<div class="clip-waveform">${this.generateWaveformBars(widthPx)}</div>`
              : ""
          }
          <div class="trim-handle end" data-handle="end"></div>
        `;

        // Clip selection & dragging
        clipEl.addEventListener("mousedown", (e) => {
          this.switchMonitorMode("program");
          const target = e.target as HTMLElement;
          if (target.dataset.handle) return; // Handled by trim listener

          if (this.activeTool === "razor") {
            e.stopPropagation();
            e.preventDefault();
            const contentRect = this.timelineContentArea.getBoundingClientRect();
            let splitTime = Math.max(0, (e.clientX - contentRect.left) / this.pixelsPerSecond);
            if (this.isSnapping) {
              const snapThreshold = 10 / this.pixelsPerSecond;
              const targets = this.collectSnapTargets();
              for (const tgt of targets) {
                if (Math.abs(splitTime - tgt) < snapThreshold) {
                  splitTime = tgt;
                  break;
                }
              }
            }
            this.cutClipAtTime(clip.id, splitTime);
            return;
          }

          if (e.shiftKey || e.ctrlKey) {
            if (this.selectedClipIds.has(clip.id)) {
              this.selectedClipIds.delete(clip.id);
            } else {
              this.selectedClipIds.add(clip.id);
            }
          } else {
            if (!this.selectedClipIds.has(clip.id)) {
              this.selectedClipIds.clear();
              this.selectedClipIds.add(clip.id);
            }
          }

          this.renderTimeline();
          this.renderInspector();

          // Init drag (with layer switching and multi-select support)
          this.initClipDrag(e, clip, track);
        });

        // Trim handles
        clipEl.querySelector('[data-handle="start"]')?.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          this.initTrimDrag(e as MouseEvent, clip, "start");
        });

        clipEl.querySelector('[data-handle="end"]')?.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          this.initTrimDrag(e as MouseEvent, clip, "end");
        });

        lane.appendChild(clipEl);
      }

      // Render attached audio blocks on their assigned audio track
      if (isAudioTrack && this.project) {
        const defaultAudioTrackId = this.project.timeline.audio_tracks[0]?.id;
        for (const vTrack of this.project.timeline.video_tracks) {
          for (const vClip of vTrack.clips) {
            const vMedia = this.project.media_pool[vClip.media_id];
            if (vMedia && vMedia.has_audio && vClip.linked_clip_id == null) {
              const assignedTrackId = this.attachedAudioTrackMap.get(vClip.id) || defaultAudioTrackId;
              if (assignedTrackId === track.id) {
                const leftPx = vClip.timeline_in * this.pixelsPerSecond;
                const widthPx = Math.max(12, (vClip.timeline_out - vClip.timeline_in) * this.pixelsPerSecond);

                const attachedEl = document.createElement("div");
                attachedEl.className = "timeline-clip audio attached-audio";
                attachedEl.dataset.parentVideoClipId = vClip.id;
                attachedEl.style.left = `${leftPx}px`;
                attachedEl.style.width = `${widthPx}px`;
                if (this.selectedClipIds.has(vClip.id)) attachedEl.classList.add("selected");
                if (!vClip.enabled) attachedEl.classList.add("disabled");

                const clipTitle = vMedia.file_name;
                const durationText = `${(vClip.timeline_out - vClip.timeline_in).toFixed(1)}s`;

                attachedEl.innerHTML = `
                  <div class="clip-header-row">
                    <span class="clip-title-text" title="${clipTitle} (Attached Audio - Drag vertically to change audio layer)">
                      <i class="bi bi-link-45deg"></i> ${clipTitle}
                    </span>
                    <span class="clip-duration-badge">[ATTACHED] ${durationText}</span>
                  </div>
                  <div class="clip-waveform">${this.generateWaveformBars(widthPx)}</div>
                `;

                // Selecting or dragging attached audio: can change audio layers vertically, while horizontal position follows video
                attachedEl.addEventListener("mousedown", (e) => {
                  this.switchMonitorMode("program");

                  if (this.activeTool === "razor") {
                    e.stopPropagation();
                    e.preventDefault();
                    const contentRect = this.timelineContentArea.getBoundingClientRect();
                    let splitTime = Math.max(0, (e.clientX - contentRect.left) / this.pixelsPerSecond);
                    if (this.isSnapping) {
                      const snapThreshold = 10 / this.pixelsPerSecond;
                      const targets = this.collectSnapTargets();
                      for (const tgt of targets) {
                        if (Math.abs(splitTime - tgt) < snapThreshold) {
                          splitTime = tgt;
                          break;
                        }
                      }
                    }
                    this.cutClipAtTime(vClip.id, splitTime);
                    return;
                  }

                  if (e.shiftKey || e.ctrlKey) {
                    if (this.selectedClipIds.has(vClip.id)) {
                      this.selectedClipIds.delete(vClip.id);
                    } else {
                      this.selectedClipIds.add(vClip.id);
                    }
                  } else {
                    this.selectedClipIds.clear();
                    this.selectedClipIds.add(vClip.id);
                  }

                  this.renderTimeline();
                  this.renderInspector();

                  // Move attached audio vertically between audio layers
                  this.initAttachedAudioDrag(e, vClip, track);
                });

                lane.appendChild(attachedEl);
              }
            }
          }
        }
      }

      this.trackLanesContainer.appendChild(lane);
    }
  }

  generateWaveformBars(widthPx: number): string {
    const numBars = Math.floor(widthPx / 4);
    let bars = "";
    for (let i = 0; i < numBars; i++) {
      const height = 3 + Math.sin(i * 0.8) * 4 + Math.cos(i * 1.5) * 5;
      bars += `<div class="waveform-bar" style="height: ${Math.max(2, height)}px;"></div>`;
    }
    return bars;
  }

  initAttachedAudioDrag(_e: MouseEvent, vClip: Clip, currentAudioTrack: Track) {
    let targetTrackId = this.attachedAudioTrackMap.get(vClip.id) || currentAudioTrack.id;

    const findAudioLaneAtY = (clientY: number): HTMLElement | null => {
      const lanes = Array.from(
        this.trackLanesContainer.querySelectorAll<HTMLElement>(".track-lane[data-track-type='Audio']")
      );
      for (const l of lanes) {
        const rect = l.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          return l;
        }
      }
      return null;
    };

    const onMouseMove = (moveEv: MouseEvent) => {
      const lane = findAudioLaneAtY(moveEv.clientY);
      const audioLanes = this.trackLanesContainer.querySelectorAll<HTMLElement>(
        ".track-lane[data-track-type='Audio']"
      );
      audioLanes.forEach((l) => l.classList.remove("drag-target"));

      if (lane && lane.dataset.trackId) {
        lane.classList.add("drag-target");
        const newTrackId = lane.dataset.trackId;
        if (newTrackId !== targetTrackId) {
          targetTrackId = newTrackId;
          this.attachedAudioTrackMap.set(vClip.id, newTrackId);
          this.renderTimeline();
        }
      }
    };

    const onMouseUp = async () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);

      const audioLanes = this.trackLanesContainer.querySelectorAll<HTMLElement>(".track-lane");
      audioLanes.forEach((l) => l.classList.remove("drag-target"));

      if (targetTrackId) {
        this.attachedAudioTrackMap.set(vClip.id, targetTrackId);
        vClip.assigned_audio_track_id = targetTrackId;
        try {
          await invoke("set_clip_assigned_audio_track", {
            clipId: vClip.id,
            trackId: targetTrackId,
          });
          await this.fetchProject();
        } catch (err) {
          console.error("Failed to update clip assigned audio track:", err);
        }
      }
      this.renderTimeline();
      this.renderCurrentFrame();
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  initMediaAssetDrag(e: MouseEvent, asset: MediaAsset) {
    if (e.button !== 0) return; // Only primary left-click
    const target = e.target as HTMLElement;
    if (target.closest('[data-action="add"]') || target.closest('[data-action="remove"]')) {
      return; // Handled by action buttons
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let isDragging = false;
    let floatingAvatar: HTMLElement | null = null;
    let targetTrack: Track | undefined;
    let dropTimeSec: number = 0;

    const duration =
      asset.media_type === "Adjustment" || asset.media_type === "Image"
        ? asset.duration_seconds > 0 && asset.duration_seconds !== 3600.0
          ? asset.duration_seconds
          : 5.0
        : asset.duration_seconds > 0
        ? asset.duration_seconds
        : 5.0;

    const onMouseMove = (moveEv: MouseEvent) => {
      if (!isDragging) {
        if (Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) < 5) {
          return;
        }
        isDragging = true;
        document.body.style.userSelect = "none";

        floatingAvatar = document.createElement("div");
        floatingAvatar.className = "floating-media-drag-avatar";
        floatingAvatar.innerHTML = `
          <i class="bi ${
            asset.media_type === "Audio"
              ? "bi-music-note-beamed"
              : asset.media_type === "Image"
              ? "bi-image"
              : asset.media_type === "Adjustment"
              ? "bi-layers-fill"
              : "bi-film"
          }"></i>
          <span>${asset.media_type === "Adjustment" ? "Adjustment Layer" : asset.file_name}</span>
          <span class="avatar-duration">${this.formatTimecode(duration)}</span>
        `;
        document.body.appendChild(floatingAvatar);
      }

      if (floatingAvatar) {
        floatingAvatar.style.left = `${moveEv.clientX + 14}px`;
        floatingAvatar.style.top = `${moveEv.clientY + 14}px`;
      }

      // Check if mouse is over timeline area
      const timelineArea = this.timelineScrollArea || this.timelineContentArea;
      if (!timelineArea || !this.project) return;
      const scrollRect = timelineArea.getBoundingClientRect();

      const isOverTimeline =
        moveEv.clientX >= scrollRect.left &&
        moveEv.clientX <= scrollRect.right &&
        moveEv.clientY >= scrollRect.top &&
        moveEv.clientY <= scrollRect.bottom;

      if (isOverTimeline) {
        // Find track lane under cursor
        const lanes = Array.from(this.trackLanesContainer.querySelectorAll<HTMLElement>(".track-lane"));
        let matchedLane: HTMLElement | null = null;
        for (const l of lanes) {
          const r = l.getBoundingClientRect();
          if (moveEv.clientY >= r.top && moveEv.clientY <= r.bottom) {
            matchedLane = l;
            break;
          }
        }
        if (!matchedLane && lanes.length > 0) {
          let minD = Infinity;
          for (const l of lanes) {
            const r = l.getBoundingClientRect();
            const mid = (r.top + r.bottom) / 2;
            const d = Math.abs(moveEv.clientY - mid);
            if (d < minD) {
              minD = d;
              matchedLane = l;
            }
          }
        }

        if (matchedLane && matchedLane.dataset.trackId) {
          targetTrack = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks].find(
            (t) => t.id === matchedLane.dataset.trackId
          );
        }

        if (!targetTrack) {
          targetTrack =
            asset.media_type === "Audio"
              ? this.project.timeline.audio_tracks[0]
              : this.project.timeline.video_tracks[0];
        }

        const isAudioTrack = targetTrack?.track_type === "Audio";
        const isInvalid =
          (asset.media_type === "Audio" && !isAudioTrack) ||
          (asset.media_type !== "Audio" && isAudioTrack);

        const contentRect = this.timelineContentArea.getBoundingClientRect();
        const mouseX = moveEv.clientX - contentRect.left;
        dropTimeSec = Math.max(0, mouseX / this.pixelsPerSecond);

        if (this.isSnapping) {
          const snapThresholdSec = 10 / this.pixelsPerSecond;
          if (Math.abs(dropTimeSec - this.playhead) < snapThresholdSec) {
            dropTimeSec = this.playhead;
          }
          for (const tr of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
            for (const cl of tr.clips) {
              if (Math.abs(dropTimeSec - cl.timeline_in) < snapThresholdSec) {
                dropTimeSec = cl.timeline_in;
              } else if (Math.abs(dropTimeSec - cl.timeline_out) < snapThresholdSec) {
                dropTimeSec = cl.timeline_out;
              }
            }
          }
        }

        if (this.timelineDropPreview) {
          this.timelineDropPreview.style.display = "flex";
          this.timelineDropPreview.className = isInvalid ? "invalid" : "";
          if (matchedLane) {
            const laneRect = matchedLane.getBoundingClientRect();
            const topPx = Math.round(laneRect.top - contentRect.top + 4);
            this.timelineDropPreview.style.top = `${topPx}px`;
          } else {
            this.timelineDropPreview.style.top = "4px";
          }
          const leftPx = dropTimeSec * this.pixelsPerSecond;
          const widthPx = Math.max(20, duration * this.pixelsPerSecond);
          this.timelineDropPreview.style.left = `${leftPx}px`;
          this.timelineDropPreview.style.width = `${widthPx}px`;
          this.timelineDropPreview.innerHTML = `
            <i class="bi ${
              asset.media_type === "Audio"
                ? "bi-music-note-beamed"
                : asset.media_type === "Image"
                ? "bi-image"
                : asset.media_type === "Adjustment"
                ? "bi-layers-fill"
                : "bi-film"
            }"></i>
            <span>${isInvalid ? "Incompatible Track" : (asset.media_type === "Adjustment" ? "Adjustment Layer (5s)" : asset.file_name)}</span>
          `;
        }

        lanes.forEach((l) => {
          if (l === matchedLane && !isInvalid) {
            l.classList.add("drag-target");
          } else {
            l.classList.remove("drag-target");
          }
        });
      } else {
        if (this.timelineDropPreview) {
          this.timelineDropPreview.style.display = "none";
        }
        this.trackLanesContainer.querySelectorAll(".track-lane").forEach((l) => l.classList.remove("drag-target"));

        // If hovering over another media item in the bin, show reorder indicator
        const elUnderMouse = document.elementFromPoint(moveEv.clientX, moveEv.clientY);
        const overItem = elUnderMouse?.closest(".media-item") as HTMLElement | null;
        this.mediaListContainer.querySelectorAll(".media-item").forEach((it) => {
          it.classList.remove("drag-over-before", "drag-over-after");
        });
        if (overItem && overItem.dataset.assetId !== asset.id) {
          const rect = overItem.getBoundingClientRect();
          const isBefore =
            this.mediaViewMode === "grid"
              ? moveEv.clientX < rect.left + rect.width / 2
              : moveEv.clientY < rect.top + rect.height / 2;
          if (isBefore) {
            overItem.classList.add("drag-over-before");
          } else {
            overItem.classList.add("drag-over-after");
          }
        }
      }
    };

    const onMouseUp = async (upEv: MouseEvent) => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      document.body.style.userSelect = "";

      if (floatingAvatar) {
        floatingAvatar.remove();
        floatingAvatar = null;
      }
      if (this.timelineDropPreview) {
        this.timelineDropPreview.style.display = "none";
      }
      this.trackLanesContainer.querySelectorAll(".track-lane").forEach((l) => l.classList.remove("drag-target"));
      this.mediaListContainer.querySelectorAll(".media-item").forEach((it) => {
        it.classList.remove("drag-over-before", "drag-over-after");
      });

      if (!isDragging) {
        // Just clicked -> preview in monitor
        this.switchMonitorMode("source", asset);
        return;
      }

      // Check where user released the mouse
      const elUnderMouse = document.elementFromPoint(upEv.clientX, upEv.clientY);
      const isTimelineTarget =
        elUnderMouse?.closest("#timeline-content-area") ||
        elUnderMouse?.closest("#timeline-scroll-area") ||
        elUnderMouse?.closest(".track-lane") ||
        elUnderMouse?.closest("#track-lanes-container") ||
        elUnderMouse?.closest(".timeline-section");

      if (isTimelineTarget && this.project) {
        let finalTrack = targetTrack;
        if (asset.media_type === "Audio") {
          if (!finalTrack || finalTrack.track_type !== "Audio") {
            finalTrack = this.project.timeline.audio_tracks[0];
          }
        } else {
          if (!finalTrack || finalTrack.track_type !== "Video") {
            finalTrack = this.project.timeline.video_tracks[0];
          }
        }

        if (finalTrack) {
          try {
            await invoke("add_clip", {
              trackId: finalTrack.id,
              mediaId: asset.id,
              timelineIn: dropTimeSec,
              duration: duration,
            });
            await this.fetchProject();
          } catch (err) {
            console.error("Failed to add clip via pointer drag:", err);
          }
        }
        return;
      }

      // Check if dropped onto another item in the library to reorder
      const overMediaItem = elUnderMouse?.closest(".media-item") as HTMLElement | null;
      if (overMediaItem && overMediaItem.dataset.assetId && overMediaItem.dataset.assetId !== asset.id) {
        const rect = overMediaItem.getBoundingClientRect();
        const isBefore =
          this.mediaViewMode === "grid"
            ? upEv.clientX < rect.left + rect.width / 2
            : upEv.clientY < rect.top + rect.height / 2;
        this.reorderMediaItem(asset.id, overMediaItem.dataset.assetId, isBefore);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  initClipDrag(e: MouseEvent, primaryClip: Clip, primaryTrack: Track) {
    const startX = e.clientX;
    const initialTimelineIn = primaryClip.timeline_in;
    const primaryDuration = primaryClip.timeline_out - primaryClip.timeline_in;

    // Snapshot offsets of all selected clips
    const selectedClipsList: { clip: Clip; origIn: number; origOut: number; origTrackId: string }[] = [];
    const allTracks = [...(this.project?.timeline.video_tracks || []), ...(this.project?.timeline.audio_tracks || [])];

    for (const t of allTracks) {
      for (const c of t.clips) {
        if (this.selectedClipIds.has(c.id)) {
          selectedClipsList.push({
            clip: c,
            origIn: c.timeline_in,
            origOut: c.timeline_out,
            origTrackId: t.id,
          });
        }
      }
    }

    let targetTrackId = primaryTrack.id;

    const onMouseMove = (moveEv: MouseEvent) => {
      const deltaX = moveEv.clientX - startX;
      let newPrimaryIn = Math.max(0, initialTimelineIn + deltaX / this.pixelsPerSecond);

      // Bidirectional snapping on primary clip
      if (this.isSnapping) {
        newPrimaryIn = this.applyBidirectionalSnapping(newPrimaryIn, primaryDuration, this.selectedClipIds);
      }

      const appliedDeltaSec = newPrimaryIn - initialTimelineIn;

      // Update positions for all selected clips in memory
      for (const item of selectedClipsList) {
        const d = item.origOut - item.origIn;
        item.clip.timeline_in = Math.max(0, item.origIn + appliedDeltaSec);
        item.clip.timeline_out = item.clip.timeline_in + d;
      }

      // Vertical layer detection: detect track lane under cursor and update immediately
      const lanes = document.querySelectorAll<HTMLElement>(".track-lane");
      lanes.forEach((lane) => lane.classList.remove("drag-target"));

      for (const lane of Array.from(lanes)) {
        const rect = lane.getBoundingClientRect();
        if (moveEv.clientY >= rect.top && moveEv.clientY <= rect.bottom) {
          const laneTrackType = lane.dataset.trackType;
          if (laneTrackType === primaryTrack.track_type) {
            lane.classList.add("drag-target");
            const newTargetTrackId = lane.dataset.trackId || primaryTrack.id;
            if (newTargetTrackId !== targetTrackId && this.project) {
              const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];
              const fromTrack = allTracks.find((t) => t.id === targetTrackId);
              const toTrack = allTracks.find((t) => t.id === newTargetTrackId);
              if (fromTrack && toTrack) {
                const idx = fromTrack.clips.findIndex((c) => c.id === primaryClip.id);
                if (idx !== -1) {
                  fromTrack.clips.splice(idx, 1);
                  primaryClip.track_id = newTargetTrackId;
                  toTrack.clips.push(primaryClip);
                }
              }
              targetTrackId = newTargetTrackId;
            }
          }
          break;
        }
      }

      this.renderTimeline();
    };

    const onMouseUp = async () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);

      document.querySelectorAll<HTMLElement>(".track-lane").forEach((lane) => lane.classList.remove("drag-target"));

      try {
        if (selectedClipsList.length === 1) {
          await invoke("move_clip", {
            clipId: primaryClip.id,
            targetTrackId: targetTrackId,
            timelineIn: primaryClip.timeline_in,
          });
        } else {
          const items = selectedClipsList.map((item) => ({
            clip_id: item.clip.id,
            target_track_id: item.clip.id === primaryClip.id ? targetTrackId : item.origTrackId,
            timeline_in: item.clip.timeline_in,
          }));
          await invoke("move_clips", { items });
        }
        await this.fetchProject();
      } catch (err) {
        console.error("Failed to move clip:", err);
        await this.fetchProject();
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  initTrimDrag(e: MouseEvent, clip: Clip, handle: "start" | "end") {
    const startX = e.clientX;
    const origTimelineIn = clip.timeline_in;
    const origTimelineOut = clip.timeline_out;
    const origSourceIn = clip.source_in;
    const origSourceOut = clip.source_out;

    const media = this.project?.media_pool[clip.media_id];
    const isUnbounded = clip.is_adjustment || media?.media_type === "Adjustment" || media?.media_type === "Image";
    const maxSourceDuration = media?.duration_seconds || 3600.0;

    const onMouseMove = (moveEv: MouseEvent) => {
      const deltaSec = (moveEv.clientX - startX) / this.pixelsPerSecond;

      if (handle === "start") {
        let newIn = Math.max(0, origTimelineIn + deltaSec);

        // Snap start handle to playhead, markers, In/Out range, and other clips' boundaries
        if (this.isSnapping) {
          const thresholdSec = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets(new Set([clip.id]));
          let minDiff = thresholdSec;
          for (const tgt of targets) {
            const diff = Math.abs(newIn - tgt);
            if (diff < minDiff) {
              minDiff = diff;
              newIn = tgt;
            }
          }
        }

        if (newIn >= origTimelineOut - 0.1) {
          newIn = origTimelineOut - 0.1;
        }

        if (isUnbounded) {
          // Unbounded clips (Adjustment layers & Images) can expand or trim start freely
          clip.timeline_in = newIn;
          clip.source_in = 0;
          clip.source_out = Math.max(0.1, origTimelineOut - newIn);
        } else {
          const deltaSource = newIn - origTimelineIn;
          let newSourceIn = origSourceIn + deltaSource;

          // Bounded checks: cannot trim before 0 frame
          if (newSourceIn < 0) {
            newSourceIn = 0;
            newIn = origTimelineIn - origSourceIn;
          }

          if (newIn >= origTimelineOut - 0.1) {
            newIn = origTimelineOut - 0.1;
            newSourceIn = origSourceOut - 0.1;
          }

          clip.timeline_in = newIn;
          clip.source_in = newSourceIn;
        }
      } else {
        let newOut = origTimelineOut + deltaSec;

        // Snap end handle to playhead, markers, In/Out range, and other clips' boundaries
        if (this.isSnapping) {
          const thresholdSec = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets(new Set([clip.id]));
          let minDiff = thresholdSec;
          for (const tgt of targets) {
            const diff = Math.abs(newOut - tgt);
            if (diff < minDiff) {
              minDiff = diff;
              newOut = tgt;
            }
          }
        }

        if (isUnbounded) {
          // Unbounded clips (Adjustment layers & Images) can expand indefinitely
          if (newOut <= origTimelineIn + 0.1) {
            newOut = origTimelineIn + 0.1;
          }
          clip.timeline_out = newOut;
          clip.source_out = Math.max(0.1, clip.source_in + (newOut - origTimelineIn));
        } else {
          const deltaSource = newOut - origTimelineOut;
          let newSourceOut = origSourceOut + deltaSource;

          // Bounded checks: cannot extend beyond original media file frames
          if (newSourceOut > maxSourceDuration) {
            newSourceOut = maxSourceDuration;
            newOut = origTimelineOut + (maxSourceDuration - origSourceOut);
          }

          if (newOut <= origTimelineIn + 0.1) {
            newOut = origTimelineIn + 0.1;
            newSourceOut = origSourceIn + 0.1;
          }

          clip.timeline_out = newOut;
          clip.source_out = newSourceOut;
        }
      }

      this.renderTimeline();
    };

    const onMouseUp = async () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);

      try {
        await invoke("trim_clip", {
          clipId: clip.id,
          timelineIn: clip.timeline_in,
          timelineOut: clip.timeline_out,
          sourceIn: clip.source_in,
          sourceOut: clip.source_out,
        });
        await this.fetchProject();
      } catch (err) {
        console.error("Trim failed:", err);
        await this.fetchProject();
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  // Full Bidirectional Snapping (checks left edge, right edge, against other clips' left and right edges, playhead, In/Out range, markers)
  applyBidirectionalSnapping(candidateLeft: number, duration: number, ignoreClipIds: Set<string>): number {
    const thresholdSec = 10 / this.pixelsPerSecond; // 10px magnetic threshold
    const candidateRight = candidateLeft + duration;

    // Collect all snap target points
    const targets = this.collectSnapTargets(ignoreClipIds);

    let bestLeft = candidateLeft;
    let minDiff = thresholdSec;

    for (const tgt of targets) {
      // 1. Snap Left edge to Target
      const diffLeft = Math.abs(candidateLeft - tgt);
      if (diffLeft < minDiff) {
        minDiff = diffLeft;
        bestLeft = tgt;
      }

      // 2. Snap Right edge to Target
      const diffRight = Math.abs(candidateRight - tgt);
      if (diffRight < minDiff) {
        minDiff = diffRight;
        bestLeft = tgt - duration;
      }
    }

    return Math.max(0, bestLeft);
  }

  async splitClipAtPlayhead(specificClipId?: string) {
    if (!this.project) return;

    if (this.selectedSubtitleId && this.project.subtitles) {
      const sub = this.project.subtitles.find((s) => s.id === this.selectedSubtitleId);
      if (sub && this.playhead > sub.start + 0.05 && this.playhead < sub.end - 0.05) {
        await this.splitSubtitle(sub.id, this.playhead);
        return;
      }
    }

    let targetClip: Clip | null = null;
    const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];

    if (specificClipId) {
      for (const t of allTracks) {
        const c = t.clips.find((item) => item.id === specificClipId);
        if (c && this.playhead > c.timeline_in && this.playhead < c.timeline_out) {
          targetClip = c;
          break;
        }
      }
    }

    if (!targetClip) {
      // Check selected clips first
      for (const clipId of this.selectedClipIds) {
        for (const t of allTracks) {
          const c = t.clips.find((item) => item.id === clipId);
          if (c && this.playhead > c.timeline_in && this.playhead < c.timeline_out) {
            targetClip = c;
            break;
          }
        }
        if (targetClip) break;
      }
    }

    // Fall back to any clip under playhead
    if (!targetClip) {
      for (const t of allTracks) {
        for (const c of t.clips) {
          if (this.playhead > c.timeline_in && this.playhead < c.timeline_out) {
            targetClip = c;
            break;
          }
        }
        if (targetClip) break;
      }
    }

    if (!targetClip) {
      await this.showAlert("Cut Clip", "Place the playhead over a clip to cut/split it.", "warning");
      return;
    }

    try {
      await invoke("cut_clip", {
        clipId: targetClip.id,
        splitTime: this.playhead,
      });
      await this.fetchProject();
    } catch (err) {
      await this.showAlert("Split Failed", `Split failed: ${err}`, "error");
    }
  }

  async duplicateClip(clipId: string) {
    try {
      const newClip = await invoke<Clip>("duplicate_clip", { clipId });
      this.selectedClipIds.clear();
      this.selectedClipIds.add(newClip.id);
      await this.fetchProject();
      this.renderInspector();
    } catch (err) {
      console.error("Duplicate clip failed:", err);
    }
  }

  async separateAudioSelected(targetClipId?: string) {
    const clipId = targetClipId || Array.from(this.selectedClipIds)[0];
    if (!clipId) {
      await this.showAlert("No Selection", "Please select a video clip on the timeline first.", "warning");
      return;
    }

    try {
      const audioClip = await invoke<Clip>("separate_audio", { clipId });
      const assignedTrackId = this.attachedAudioTrackMap.get(clipId);
      if (assignedTrackId && audioClip && audioClip.track_id !== assignedTrackId) {
        await invoke("move_clip", {
          clipId: audioClip.id,
          targetTrackId: assignedTrackId,
          newTimelineIn: audioClip.timeline_in,
        });
      }
      this.attachedAudioTrackMap.delete(clipId);
      await this.fetchProject();
      this.renderInspector();
    } catch (err) {
      await this.showAlert("Separate Audio Failed", `Could not separate audio: ${err}`, "error");
    }
  }

  async restoreClipAudio(targetClipId?: string) {
    const clipId = targetClipId || Array.from(this.selectedClipIds)[0];
    if (!clipId) {
      await this.showAlert("No Selection", "Please select a video clip on the timeline first.", "warning");
      return;
    }

    try {
      await invoke("restore_clip_audio", { clipId });
      await this.fetchProject();
      this.renderInspector();
    } catch (err) {
      await this.showAlert("Restore Audio Failed", `Could not restore audio: ${err}`, "error");
    }
  }

  async deleteSelectedClips() {
    if (this.selectedSubtitleId) {
      const subId = this.selectedSubtitleId;
      this.selectedSubtitleId = null;
      await this.deleteSubtitle(subId);
      return;
    }

    if (this.selectedClipIds.size === 0) return;

    try {
      await invoke("delete_clips", { clipIds: Array.from(this.selectedClipIds) });
      this.selectedClipIds.clear();
      await this.fetchProject();
      this.renderInspector();
    } catch (err) {
      console.error("Delete failed:", err);
    }
  }

  async rippleDeleteSelectedClips() {
    if (this.selectedClipIds.size === 0) return;

    try {
      await invoke("ripple_delete_clips", { clipIds: Array.from(this.selectedClipIds) });
      this.selectedClipIds.clear();
      await this.fetchProject();
      this.renderInspector();
    } catch (err) {
      console.error("Ripple delete failed:", err);
    }
  }

  async closeAllGaps() {
    try {
      // Find all gaps across all tracks and close them
      if (!this.project) return;
      const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];
      for (const track of allTracks) {
        let lastOut = 0.0;
        for (const c of track.clips) {
          if (c.timeline_in - lastOut > 0.05) {
            await invoke("delete_gap", {
              trackId: track.id,
              gapStart: lastOut,
              gapEnd: c.timeline_in,
            });
          }
          lastOut = c.timeline_out;
        }
      }
      await this.fetchProject();
    } catch (err) {
      console.error("Failed to close gaps:", err);
    }
  }

  async undo() {
    try {
      this.project = await invoke<Project>("undo");
      this.renderTimeline();
      this.renderInspector();
      this.seek(this.playhead);
    } catch (err) {
      console.error("Undo failed:", err);
    }
  }

  async redo() {
    try {
      this.project = await invoke<Project>("redo");
      this.renderTimeline();
      this.renderInspector();
      this.seek(this.playhead);
    } catch (err) {
      console.error("Redo failed:", err);
    }
  }

  async addTrack(trackType: "video" | "audio") {
    try {
      await invoke("add_track", { trackType, name: null });
      await this.fetchProject();
    } catch (err) {
      await this.showAlert("Add Track Failed", `Add track failed: ${err}`, "error");
    }
  }

  getFirstSelectedClip(): Clip | null {
    if (!this.project || this.selectedClipIds.size === 0) return null;
    const firstId = Array.from(this.selectedClipIds)[0];
    for (const t of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
      const c = t.clips.find((item) => item.id === firstId);
      if (c) return c;
    }
    return null;
  }

  async addAdjustmentLayer(duration: number = 5.0) {
    if (!this.project) return;
    try {
      const topVideoTrack = this.project.timeline.video_tracks[0];
      const trackId = topVideoTrack ? topVideoTrack.id : undefined;
      await invoke("add_adjustment_layer", {
        trackId: trackId ?? null,
        timelineIn: this.playhead,
        duration: duration,
      });
      await this.fetchProject();
    } catch (err) {
      await this.showAlert("Adjustment Layer Failed", `Could not create adjustment layer: ${err}`, "error");
    }
  }

  async createAdjustmentLayerAsset() {
    if (!this.project) return;
    try {
      this.project = await invoke<Project>("create_adjustment_layer_asset");
      await this.fetchProject();
    } catch (err) {
      await this.showAlert("Adjustment Layer Failed", `Could not create adjustment layer asset: ${err}`, "error");
    }
  }

  async setClipTransform(clipId: string, scale?: number, rotation?: number, anchorX?: number, anchorY?: number) {
    if (!this.project) return;
    try {
      this.project = await invoke<Project>("set_clip_transform", {
        clipId,
        scale: scale ?? null,
        rotation: rotation ?? null,
        anchorX: anchorX ?? null,
        anchorY: anchorY ?? null,
      });
      this.renderTimeline();
      this.renderCurrentFrame();
    } catch (err) {
      console.error("set_clip_transform failed:", err);
    }
  }

  async toggleKeyframeAtPlayhead(clip: Clip, targetProp?: "scale" | "rotation" | "anchor" | "volume") {
    if (!this.project) return;
    const prop = targetProp || "scale";

    if (prop === "anchor") {
      const existingX = clip.keyframes?.find((k) => k.property === "anchor_x" && Math.abs(k.time - this.playhead) < 0.033);
      const existingY = clip.keyframes?.find((k) => k.property === "anchor_y" && Math.abs(k.time - this.playhead) < 0.033);
      if (existingX || existingY) {
        if (existingX) await invoke("delete_keyframe", { clipId: clip.id, keyframeId: existingX.id });
        if (existingY) await invoke("delete_keyframe", { clipId: clip.id, keyframeId: existingY.id });
      } else {
        const cur = this.getClipTransformAtTime(clip, this.playhead);
        await invoke("add_or_update_keyframe", { clipId: clip.id, property: "anchor_x", time: this.playhead, value: cur.anchorX });
        await invoke("add_or_update_keyframe", { clipId: clip.id, property: "anchor_y", time: this.playhead, value: cur.anchorY });
      }
    } else if (prop === "scale") {
      const existing = clip.keyframes?.find((k) => k.property === "scale" && Math.abs(k.time - this.playhead) < 0.033);
      if (existing) {
        await invoke("delete_keyframe", { clipId: clip.id, keyframeId: existing.id });
      } else {
        const cur = this.getClipTransformAtTime(clip, this.playhead);
        await invoke("add_or_update_keyframe", { clipId: clip.id, property: "scale", time: this.playhead, value: cur.scale });
      }
    } else if (prop === "rotation") {
      const existing = clip.keyframes?.find((k) => k.property === "rotation" && Math.abs(k.time - this.playhead) < 0.033);
      if (existing) {
        await invoke("delete_keyframe", { clipId: clip.id, keyframeId: existing.id });
      } else {
        const cur = this.getClipTransformAtTime(clip, this.playhead);
        await invoke("add_or_update_keyframe", { clipId: clip.id, property: "rotation", time: this.playhead, value: cur.rotation });
      }
    } else if (prop === "volume") {
      const existing = clip.keyframes?.find((k) => k.property === "volume" && Math.abs(k.time - this.playhead) < 0.033);
      if (existing) {
        await invoke("delete_keyframe", { clipId: clip.id, keyframeId: existing.id });
      } else {
        const cur = this.getClipVolumeAtTime(clip, this.playhead);
        await invoke("add_or_update_keyframe", { clipId: clip.id, property: "volume", time: this.playhead, value: cur });
      }
    }

    await this.fetchProject();
    this.renderTimeline();
    this.renderInspector();
    this.renderEffectControls();
    this.renderCurrentFrame();
  }

  jumpToPreviousKeyframe(clip: Clip, properties?: string[]) {
    if (!clip.keyframes || clip.keyframes.length === 0) return;
    const candidates = properties && properties.length > 0
      ? clip.keyframes.filter((k) => properties.includes(k.property))
      : clip.keyframes;
    const prev = candidates.filter((k) => k.time < this.playhead - 0.01).sort((a, b) => b.time - a.time)[0];
    if (prev) {
      this.seek(prev.time);
    }
  }

  jumpToNextKeyframe(clip: Clip, properties?: string[]) {
    if (!clip.keyframes || clip.keyframes.length === 0) return;
    const candidates = properties && properties.length > 0
      ? clip.keyframes.filter((k) => properties.includes(k.property))
      : clip.keyframes;
    const next = candidates.filter((k) => k.time > this.playhead + 0.01).sort((a, b) => a.time - b.time)[0];
    if (next) {
      this.seek(next.time);
    }
  }

  async resetClipTransform(clip: Clip) {
    if (!this.project) return;
    try {
      this.project = await invoke<Project>("set_clip_transform", {
        clipId: clip.id,
        scale: 1.0,
        rotation: 0.0,
        anchorX: 0.5,
        anchorY: 0.5,
      });
      await this.fetchProject();
      this.renderTimeline();
      this.renderInspector();
      this.renderEffectControls();
      this.renderCurrentFrame();
    } catch (err) {
      console.error("reset transform failed:", err);
    }
  }

  async stepSelectedClipScale(delta: number) {
    const clip = this.getFirstSelectedClip();
    if (!clip) return;
    const cur = this.getClipTransformAtTime(clip, this.playhead);
    const newScale = Math.max(0.05, Math.min(10.0, cur.scale + delta));
    const hasScaleKf = clip.keyframes?.some((k) => k.property === "scale") ?? false;
    if (hasScaleKf) {
      await invoke("add_or_update_keyframe", {
        clipId: clip.id,
        property: "scale",
        time: this.playhead,
        value: newScale,
      });
      await this.fetchProject();
    } else {
      await this.setClipTransform(clip.id, newScale);
    }
    this.renderInspector();
    this.renderEffectControls();
    this.renderCurrentFrame();
  }

  async stepSelectedClipRotation(delta: number) {
    const clip = this.getFirstSelectedClip();
    if (!clip) return;
    const cur = this.getClipTransformAtTime(clip, this.playhead);
    let newRot = cur.rotation + delta;
    if (newRot > 180) newRot -= 360;
    if (newRot < -180) newRot += 360;
    const hasRotKf = clip.keyframes?.some((k) => k.property === "rotation") ?? false;
    if (hasRotKf) {
      await invoke("add_or_update_keyframe", {
        clipId: clip.id,
        property: "rotation",
        time: this.playhead,
        value: newRot,
      });
      await this.fetchProject();
    } else {
      await this.setClipTransform(clip.id, undefined, newRot);
    }
    this.renderInspector();
    this.renderEffectControls();
    this.renderCurrentFrame();
  }

  renderInspector() {
    this.renderEffectControls();
    if (!this.project || this.selectedClipIds.size === 0) {
      this.inspectorContent.innerHTML = `
        <div class="empty-notice">
          <i class="bi bi-cursor" style="font-size: 20px; display: block; margin-bottom: 6px;"></i>
          Select a clip on the timeline to edit properties
        </div>
      `;
      return;
    }

    if (this.selectedClipIds.size > 1) {
      this.inspectorContent.innerHTML = `
        <div class="inspector-section">
          <div class="inspector-title">Multiple Clips Selected</div>
          <div class="prop-row">
            <span class="prop-label">Count</span>
            <span class="prop-value">${this.selectedClipIds.size} clips</span>
          </div>
          <button class="btn-action-full" id="inspector-toggle-enable-multi-btn">
            <i class="bi bi-eye-slash"></i> Toggle Enable / Disable (Shift+E)
          </button>
          <button class="btn-action-full" id="inspector-delete-multi-btn" style="color: #ef4444;">
            <i class="bi bi-trash"></i> Delete Selected Clips
          </button>
          <button class="btn-action-full" id="inspector-ripple-delete-multi-btn" style="color: #f97316;">
            <i class="bi bi-backspace"></i> Ripple Delete (Shift+Del)
          </button>
        </div>
      `;
      document.getElementById("inspector-toggle-enable-multi-btn")?.addEventListener("click", () => this.toggleSelectedClipsEnabled());
      document.getElementById("inspector-delete-multi-btn")?.addEventListener("click", () => this.deleteSelectedClips());
      document.getElementById("inspector-ripple-delete-multi-btn")?.addEventListener("click", () => this.rippleDeleteSelectedClips());
      return;
    }

    const firstId = Array.from(this.selectedClipIds)[0];
    let clip: Clip | null = null;
    let track: Track | null = null;

    const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];
    for (const t of allTracks) {
      const c = t.clips.find((item) => item.id === firstId);
      if (c) {
        clip = c;
        track = t;
        break;
      }
    }

    if (!clip || !track) {
      this.inspectorContent.innerHTML = `<div class="empty-notice">Clip not found</div>`;
      return;
    }

    const media = this.project.media_pool[clip.media_id];
    const isVideo = media?.media_type === "Video";
    const hasAudio = media?.has_audio === true;
    const isSeparated = clip.linked_clip_id != null;
    const isAdjustment = clip.is_adjustment || media?.media_type === "Adjustment";

    this.inspectorContent.innerHTML = `
      ${
        isAdjustment
          ? `<div class="inspector-section" style="background: rgba(139, 92, 246, 0.08); border-color: rgba(139, 92, 246, 0.3);">
              <div class="adjustment-badge"><i class="bi bi-layers-fill"></i> Adjustment Layer</div>
              <div class="adjustment-desc">Applies zoom, rotation, anchor, and future effects to all video tracks underneath.</div>
            </div>`
          : ""
      }

      <div class="inspector-section">
        <div class="inspector-title">Media Information</div>
        <div class="prop-row">
          <span class="prop-label">File</span>
          <span class="prop-value" title="${media?.original_path}">${isAdjustment ? "Adjustment Layer" : media?.file_name || "Unknown"}</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">Type</span>
          <span class="prop-value">${isAdjustment ? "Adjustment" : media?.media_type || "Unknown"}</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">Track</span>
          <span class="prop-value">${track.name}</span>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-title">Timing & Trim</div>
        <div class="prop-row">
          <span class="prop-label">Timeline Start</span>
          <span class="prop-value">${clip.timeline_in.toFixed(2)}s</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">Timeline End</span>
          <span class="prop-value">${clip.timeline_out.toFixed(2)}s</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">Duration</span>
          <span class="prop-value">${(clip.timeline_out - clip.timeline_in).toFixed(2)}s</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">Source In</span>
          <span class="prop-value">${clip.source_in.toFixed(2)}s</span>
        </div>
        <div class="prop-row">
          <span class="prop-label">Source Out</span>
          <span class="prop-value">${clip.source_out.toFixed(2)}s</span>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-title">Visibility & State</div>
        <div class="prop-row">
          <span class="prop-label">Enabled</span>
          <input type="checkbox" id="inspector-clip-enabled" ${clip.enabled ? "checked" : ""} style="cursor: pointer;" />
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-title">Quick Actions</div>
        ${
          isVideo && hasAudio && !isSeparated
            ? `<button class="btn-action-full" id="inspector-separate-btn">
                <i class="bi bi-music-note-beamed"></i> Separate Audio
               </button>`
            : isVideo && hasAudio && isSeparated
            ? `<button class="btn-action-full" id="inspector-restore-audio-btn">
                <i class="bi bi-arrow-counterclockwise"></i> Restore Audio
               </button>`
            : ""
        }
        <button class="btn-action-full" id="inspector-split-btn">
          <i class="bi bi-scissors"></i> Cut Here (Ctrl+K)
        </button>
        <button class="btn-action-full" id="inspector-delete-btn" style="color: #ef4444;">
          <i class="bi bi-trash"></i> Delete Clip (Del)
        </button>
        <button class="btn-action-full" id="inspector-ripple-delete-btn" style="color: #f97316;">
          <i class="bi bi-backspace"></i> Ripple Delete (Shift+Del)
        </button>
      </div>
    `;

    // Wire up Enabled Checkbox
    const enabledCheck = document.getElementById("inspector-clip-enabled") as HTMLInputElement;
    enabledCheck?.addEventListener("change", (e) => {
      const enabled = (e.target as HTMLInputElement).checked;
      if (clip) {
        this.setClipEnabled(clip.id, enabled);
      }
    });

    // Wire up Quick Action Buttons
    document.getElementById("inspector-separate-btn")?.addEventListener("click", () => this.separateAudioSelected());
    document.getElementById("inspector-restore-audio-btn")?.addEventListener("click", () => this.restoreClipAudio());
    document.getElementById("inspector-split-btn")?.addEventListener("click", () => this.splitClipAtPlayhead());
    document.getElementById("inspector-delete-btn")?.addEventListener("click", () => this.deleteSelectedClips());
    document.getElementById("inspector-ripple-delete-btn")?.addEventListener("click", () => this.rippleDeleteSelectedClips());
  }

  findClipById(clipId: string): Clip | null {
    if (!this.project) return null;
    for (const track of [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks]) {
      const c = track.clips.find(clip => clip.id === clipId);
      if (c) return c;
    }
    return null;
  }

  switchLeftTab(tab: "media" | "subtitles" | "effects") {
    if (tab === "effects") {
      this.switchRightTab("effects");
      return;
    }
    this.activeLeftTab = tab;
    const tabMedia = document.getElementById("tab-btn-media");
    const tabSubtitles = document.getElementById("tab-btn-subtitles");
    const contentMedia = document.getElementById("tab-content-media");
    const contentSubtitles = document.getElementById("tab-content-subtitles");
    const mediaActions = document.getElementById("media-header-actions");

    tabMedia?.classList.toggle("active", tab === "media");
    tabSubtitles?.classList.toggle("active", tab === "subtitles");

    if (contentMedia) contentMedia.style.display = tab === "media" ? "flex" : "none";
    if (contentSubtitles) contentSubtitles.style.display = tab === "subtitles" ? "flex" : "none";
    if (mediaActions) mediaActions.style.display = tab === "media" ? "flex" : "none";

    if (tab === "subtitles") {
      this.renderSubtitlesPanel();
    }
  }

  switchRightTab(tab: "effects" | "properties") {
    this.activeRightTab = tab;
    const tabEffects = document.getElementById("tab-btn-effects");
    const tabProperties = document.getElementById("tab-btn-properties");
    const contentEffects = document.getElementById("tab-content-effects");
    const contentProperties = document.getElementById("inspector-content");

    tabEffects?.classList.toggle("active", tab === "effects");
    tabProperties?.classList.toggle("active", tab === "properties");

    if (contentEffects) contentEffects.style.display = tab === "effects" ? "flex" : "none";
    if (contentProperties) contentProperties.style.display = tab === "properties" ? "flex" : "none";

    if (tab === "effects") {
      this.renderEffectControls();
    } else {
      this.renderInspector();
    }
  }

  applyLiveTransform(clipId: string, param: "scale" | "rotation" | "anchorX" | "anchorY", val: number) {
    const liveClip = this.findClipById(clipId);
    let transient = this.activeTransientTransform.get(clipId);
    if (!transient) {
      transient = {};
      this.activeTransientTransform.set(clipId, transient);
    }
    transient[param] = val;

    if (liveClip) {
      if (param === "scale") liveClip.scale = val;
      if (param === "rotation") liveClip.rotation = val;
      if (param === "anchorX") liveClip.anchor_x = val;
      if (param === "anchorY") liveClip.anchor_y = val;

      if (liveClip.keyframes) {
        const propName = param === "scale" ? "scale" : param === "rotation" ? "rotation" : param === "anchorX" ? "anchor_x" : "anchor_y";
        const kf = liveClip.keyframes.find((k) => k.property === propName && Math.abs(k.time - this.playhead) < 0.04);
        if (kf) {
          kf.value = val;
        }
      }
    }

    // Synchronize UI labels & inputs across both Inspector and Premiere Pro Effect Controls
    if (param === "scale") {
      const el = document.getElementById("inspector-scale-val");
      if (el) el.textContent = `${Math.round(val * 100)}%`;
      const prEl = document.getElementById("pr-val-scale");
      if (prEl) prEl.textContent = `${(val * 100).toFixed(1)}%`;
    } else if (param === "rotation") {
      const el = document.getElementById("inspector-rotation-val");
      if (el) el.textContent = `${Math.round(val)}°`;
      const prEl = document.getElementById("pr-val-rotation");
      if (prEl) prEl.textContent = `${val.toFixed(1)}°`;
    } else if (param === "anchorX") {
      const el = document.getElementById("inspector-anchor-x-val");
      if (el) el.textContent = `${Math.round(val * 100)}%`;
      const prEl = document.getElementById("pr-val-anchor-x");
      if (prEl) prEl.textContent = `${(val * 100).toFixed(1)}%`;
    } else if (param === "anchorY") {
      const el = document.getElementById("inspector-anchor-y-val");
      if (el) el.textContent = `${Math.round(val * 100)}%`;
      const prEl = document.getElementById("pr-val-anchor-y");
      if (prEl) prEl.textContent = `${(val * 100).toFixed(1)}%`;
    }

    this.renderCurrentFrame(false);
  }

  async commitTransform(clipId: string, param: "scale" | "rotation" | "anchorX" | "anchorY", val: number) {
    const liveClip = this.findClipById(clipId);
    if (!liveClip) return;

    const propName = param === "scale" ? "scale" : param === "rotation" ? "rotation" : param === "anchorX" ? "anchor_x" : "anchor_y";
    const hasKeyframesForProp = liveClip.keyframes?.some((k) => k.property === propName) ?? false;

    if (hasKeyframesForProp) {
      await invoke("add_or_update_keyframe", {
        clipId: liveClip.id,
        property: propName,
        time: this.playhead,
        value: val,
      });
    } else {
      if (param === "scale") {
        liveClip.scale = val;
        await invoke("set_clip_transform", { clipId: liveClip.id, scale: val });
      } else if (param === "rotation") {
        liveClip.rotation = val;
        await invoke("set_clip_transform", { clipId: liveClip.id, rotation: val });
      } else if (param === "anchorX") {
        liveClip.anchor_x = val;
        await invoke("set_clip_transform", { clipId: liveClip.id, anchorX: val });
      } else if (param === "anchorY") {
        liveClip.anchor_y = val;
        await invoke("set_clip_transform", { clipId: liveClip.id, anchorY: val });
      }
    }

    this.activeTransientTransform.delete(clipId);
    await this.fetchProject();
    this.renderTimeline();
    this.renderInspector();
    this.renderEffectControls();
    this.renderCurrentFrame();
  }

  updateMiniPlayhead() {
    const playheadEl = document.getElementById("pr-mini-playhead");
    const tcEl = document.getElementById("pr-fx-cur-tc");
    if (!playheadEl) return;

    if (this.selectedClipIds.size === 0) {
      playheadEl.style.display = "none";
      return;
    }
    const clipId = Array.from(this.selectedClipIds)[0];
    const clip = this.findClipById(clipId);
    if (!clip) {
      playheadEl.style.display = "none";
      return;
    }

    const clipDuration = Math.max(0.001, clip.timeline_out - clip.timeline_in);
    const localPlayhead = Math.max(0, Math.min(clipDuration, this.playhead - clip.timeline_in));
    const isWithinClip = this.playhead >= clip.timeline_in - 0.01 && this.playhead <= clip.timeline_out + 0.01;
    const playheadPct = Math.max(0, Math.min(100, (localPlayhead / clipDuration) * 100));

    playheadEl.style.display = isWithinClip ? "block" : "none";
    playheadEl.style.left = `${playheadPct}%`;

    if (tcEl) {
      tcEl.textContent = this.formatTimecode(localPlayhead);
    }

    // Dynamic value shifting when the playhead line moves
    this.updateEffectControlsValues();
  }

  updateEffectControlsValues() {
    if (this.selectedClipIds.size === 0) return;
    const clipId = Array.from(this.selectedClipIds)[0];
    const clip = this.findClipById(clipId);
    if (!clip) return;

    // 1. Shift property values dynamically at current playhead
    const transform = this.getClipTransformAtTime(clip, this.playhead);
    const volume = this.getClipVolumeAtTime(clip, this.playhead);

    const elScale = document.getElementById("pr-val-scale");
    if (elScale && !elScale.querySelector("input") && !this.activeTransientTransform.has(clip.id)) {
      elScale.textContent = `${(transform.scale * 100).toFixed(1)}%`;
    }
    const elRot = document.getElementById("pr-val-rotation");
    if (elRot && !elRot.querySelector("input") && !this.activeTransientTransform.has(clip.id)) {
      elRot.textContent = `${transform.rotation.toFixed(1)}°`;
    }
    const elAx = document.getElementById("pr-val-anchor-x");
    if (elAx && !elAx.querySelector("input") && !this.activeTransientTransform.has(clip.id)) {
      elAx.textContent = `${(transform.anchorX * 100).toFixed(1)}%`;
    }
    const elAy = document.getElementById("pr-val-anchor-y");
    if (elAy && !elAy.querySelector("input") && !this.activeTransientTransform.has(clip.id)) {
      elAy.textContent = `${(transform.anchorY * 100).toFixed(1)}%`;
    }
    const elVol = document.getElementById("pr-val-volume");
    if (elVol && !elVol.querySelector("input")) {
      elVol.textContent = `${Math.round(volume * 100)}%`;
    }

    // 2. Update diamond icon states at playhead
    const kfs = clip.keyframes || [];
    const onScale = kfs.some((k) => k.property === "scale" && Math.abs(k.time - this.playhead) < 0.04);
    const onRot = kfs.some((k) => k.property === "rotation" && Math.abs(k.time - this.playhead) < 0.04);
    const onAnchor = kfs.some((k) => (k.property === "anchor_x" || k.property === "anchor_y") && Math.abs(k.time - this.playhead) < 0.04);

    const btnScaleKf = document.getElementById("pr-kf-toggle-scale");
    if (btnScaleKf) {
      btnScaleKf.classList.toggle("active", onScale);
      btnScaleKf.innerHTML = `<i class="bi ${onScale ? "bi-diamond-fill" : "bi-diamond"}"></i>`;
    }
    const btnRotKf = document.getElementById("pr-kf-toggle-rot");
    if (btnRotKf) {
      btnRotKf.classList.toggle("active", onRot);
      btnRotKf.innerHTML = `<i class="bi ${onRot ? "bi-diamond-fill" : "bi-diamond"}"></i>`;
    }
    const btnAnchorKf = document.getElementById("pr-kf-toggle-anchor");
    if (btnAnchorKf) {
      btnAnchorKf.classList.toggle("active", onAnchor);
      btnAnchorKf.innerHTML = `<i class="bi ${onAnchor ? "bi-diamond-fill" : "bi-diamond"}"></i>`;
    }

    // 3. Highlight any mini-timeline diamonds that align with playhead
    const diamonds = document.querySelectorAll<HTMLElement>(".pr-kf-diamond");
    diamonds.forEach((d) => {
      const kfTime = parseFloat(d.dataset.time || "-999");
      const isAtKf = Math.abs(kfTime - this.playhead) < 0.04;
      d.classList.toggle("active", isAtKf);
    });
  }

  loadPanelDimensions() {
    const savedLeft = localStorage.getItem("axion-col-left-width") || localStorage.getItem("axion-left-panel-width");
    if (savedLeft) {
      document.documentElement.style.setProperty("--col-left-width", savedLeft);
      document.documentElement.style.setProperty("--left-panel-width", savedLeft);
    }
    const savedRight = localStorage.getItem("axion-col-right-width");
    if (savedRight) {
      const containerWidth = window.innerWidth;
      const leftW = parseFloat(savedLeft || "320") || 320;
      const parsedRight = parseFloat(savedRight) || 360;
      const maxRight = Math.max(280, containerWidth - leftW - 300 - 14);
      const safeRight = Math.max(280, Math.min(parsedRight, maxRight));
      document.documentElement.style.setProperty("--col-right-width", `${safeRight}px`);
    }
    const savedCenterHeight = localStorage.getItem("axion-center-preview-height");
    if (savedCenterHeight) {
      document.documentElement.style.setProperty("--center-preview-height", savedCenterHeight);
    }
    const savedTree = localStorage.getItem("axion-fx-tree-width");
    if (savedTree) {
      document.documentElement.style.setProperty("--fx-tree-width", savedTree);
    }
  }

  setupPanelResizers() {
    const mainLayout = document.getElementById("app-main-layout") || document.querySelector(".workspace") as HTMLElement;
    const leftResizer = document.getElementById("resizer-left");
    const rightResizer = document.getElementById("resizer-right");
    const centerVResizer = document.getElementById("resizer-center-vertical");
    const colLeft = document.getElementById("col-left");
    const colRight = document.getElementById("col-right");
    const previewPanel = document.getElementById("preview-panel");

    // 1. Left Column Resizer (Horizontal)
    if (leftResizer) {
      let isDragging = false;
      let startX = 0;
      let startWidth = 320;

      leftResizer.addEventListener("mousedown", (e) => {
        isDragging = true;
        startX = e.clientX;
        startWidth = colLeft ? colLeft.getBoundingClientRect().width : 320;
        mainLayout?.classList.add("is-resizing");
        leftResizer.classList.add("resizing");
        e.preventDefault();
      });

      window.addEventListener("mousemove", (e) => {
        if (!isDragging) return;
        const containerWidth = mainLayout ? mainLayout.clientWidth : window.innerWidth;
        const rightWidth = colRight ? colRight.getBoundingClientRect().width : 320;
        const minCenter = 300;
        const maxLeft = Math.max(220, containerWidth - rightWidth - minCenter - 14);
        const dx = e.clientX - startX;
        const newWidth = Math.max(220, Math.min(maxLeft, Math.min(600, startWidth + dx)));
        document.documentElement.style.setProperty("--col-left-width", `${newWidth}px`);
        document.documentElement.style.setProperty("--left-panel-width", `${newWidth}px`);
        localStorage.setItem("axion-col-left-width", `${newWidth}px`);
        this.quickResizeSync();
      });

      window.addEventListener("mouseup", () => {
        if (isDragging) {
          isDragging = false;
          mainLayout?.classList.remove("is-resizing");
          leftResizer.classList.remove("resizing");
          this.renderTimeline();
        }
      });
    }

    // 2. Right Column Resizer (Horizontal)
    if (rightResizer) {
      let isDragging = false;
      let startX = 0;
      let startWidth = 360;

      rightResizer.addEventListener("mousedown", (e) => {
        isDragging = true;
        startX = e.clientX;
        startWidth = colRight ? colRight.getBoundingClientRect().width : 360;
        mainLayout?.classList.add("is-resizing");
        rightResizer.classList.add("resizing");
        e.preventDefault();
      });

      window.addEventListener("mousemove", (e) => {
        if (!isDragging) return;
        const containerWidth = mainLayout ? mainLayout.clientWidth : window.innerWidth;
        const leftWidth = colLeft ? colLeft.getBoundingClientRect().width : 320;
        const minCenter = 300;
        const maxRight = Math.max(280, containerWidth - leftWidth - minCenter - 14);
        const dx = startX - e.clientX; // Dragging left increases right column width
        const newWidth = Math.max(280, Math.min(maxRight, Math.min(700, startWidth + dx)));
        document.documentElement.style.setProperty("--col-right-width", `${newWidth}px`);
        localStorage.setItem("axion-col-right-width", `${newWidth}px`);
        this.quickResizeSync();
      });

      window.addEventListener("mouseup", () => {
        if (isDragging) {
          isDragging = false;
          mainLayout?.classList.remove("is-resizing");
          rightResizer.classList.remove("resizing");
          this.renderTimeline();
        }
      });
    }

    // 3. Center Column Vertical Resizer (Preview Monitor vs Timeline)
    if (centerVResizer) {
      let isDragging = false;
      let startY = 0;
      let startHeight = 360;

      centerVResizer.addEventListener("mousedown", (e) => {
        isDragging = true;
        startY = e.clientY;
        startHeight = previewPanel ? previewPanel.getBoundingClientRect().height : 360;
        mainLayout?.classList.add("is-resizing");
        centerVResizer.classList.add("resizing");
        e.preventDefault();
      });

      window.addEventListener("mousemove", (e) => {
        if (!isDragging) return;
        const dy = e.clientY - startY;
        const colCenter = document.getElementById("col-center");
        const totalHeight = colCenter ? colCenter.getBoundingClientRect().height : window.innerHeight - 90;
        const minPreviewHeight = 180;
        const maxPreviewHeight = Math.max(minPreviewHeight, totalHeight - 160);
        const newHeight = Math.max(minPreviewHeight, Math.min(maxPreviewHeight, startHeight + dy));
        document.documentElement.style.setProperty("--center-preview-height", `${newHeight}px`);
        localStorage.setItem("axion-center-preview-height", `${newHeight}px`);
        this.quickResizeSync();
      });

      window.addEventListener("mouseup", () => {
        if (isDragging) {
          isDragging = false;
          mainLayout?.classList.remove("is-resizing");
          centerVResizer.classList.remove("resizing");
          this.renderTimeline();
        }
      });
    }
  }

  attachNumericScrubEdit(
    el: HTMLElement | null,
    getVal: () => number,
    setVal: (val: number, isLive: boolean) => void | Promise<void>,
    format: (val: number) => string,
    options: {
      min?: number;
      max?: number;
      isPercent?: boolean;
      isDegrees?: boolean;
    } = {}
  ) {
    if (!el) return;

    el.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      e.preventDefault();
      e.stopPropagation();

      const startX = e.clientX;
      const initialVal = getVal();
      let currentVal = initialVal;
      let hasDragged = false;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const dx = moveEvent.clientX - startX;
        if (!hasDragged && Math.abs(dx) > 2) {
          hasDragged = true;
        }
        if (hasDragged) {
          let stepDelta: number;
          if (options.isPercent) {
            stepDelta = moveEvent.shiftKey ? dx * 0.001 : dx * 0.005;
          } else if (options.isDegrees) {
            stepDelta = moveEvent.shiftKey ? dx * 0.1 : dx * 0.5;
          } else {
            stepDelta = moveEvent.shiftKey ? dx * 0.001 : dx * 0.01;
          }

          currentVal = initialVal + stepDelta;
          if (options.min !== undefined) currentVal = Math.max(options.min, currentVal);
          if (options.max !== undefined) currentVal = Math.min(options.max, currentVal);

          el.textContent = format(currentVal);
          setVal(currentVal, true);
        }
      };

      const onMouseUp = () => {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);

        if (hasDragged) {
          setVal(currentVal, false);
        } else {
          const curVal = getVal();
          const displayNum = options.isPercent ? (curVal * 100).toFixed(1) : curVal.toFixed(1);
          el.innerHTML = `<input type="text" class="pr-fx-inline-edit" value="${displayNum}" />`;
          const input = el.querySelector("input") as HTMLInputElement;
          if (!input) return;
          input.focus();
          input.select();

          let committed = false;
          const commit = () => {
            if (committed) return;
            committed = true;
            let typed = parseFloat(input.value);
            if (!isNaN(typed)) {
              if (options.isPercent) typed = typed / 100;
              if (options.min !== undefined) typed = Math.max(options.min, typed);
              if (options.max !== undefined) typed = Math.min(options.max, typed);
              setVal(typed, false);
            } else {
              el.textContent = format(getVal());
            }
          };

          input.addEventListener("blur", commit);
          input.addEventListener("keydown", (ke) => {
            if (ke.key === "Enter") {
              ke.preventDefault();
              input.blur();
            } else if (ke.key === "Escape") {
              committed = true;
              el.textContent = format(curVal);
            } else if (ke.key === "ArrowUp" || ke.key === "ArrowDown") {
              ke.preventDefault();
              const delta = (ke.key === "ArrowUp" ? 1 : -1) * (ke.shiftKey ? 0.1 : 1.0);
              const num = (parseFloat(input.value) || 0) + delta;
              input.value = num.toFixed(ke.shiftKey ? 1 : 0);
              input.select();
            }
          });
        }
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    });
  }

  renderEffectControls() {
    const container = document.getElementById("tab-content-effects");
    if (!container) return;

    if (this.selectedClipIds.size === 0 || !this.project) {
      container.innerHTML = `
        <div class="empty-notice">
          <i class="bi bi-sliders" style="font-size: 24px; display: block; margin-bottom: 8px; color: var(--text-faint);"></i>
          Select a clip on the timeline to edit Effect Controls
        </div>
      `;
      return;
    }

    const firstClipId = Array.from(this.selectedClipIds)[0];
    const clip = this.findClipById(firstClipId);
    if (!clip) {
      container.innerHTML = `
        <div class="empty-notice">
          <i class="bi bi-sliders" style="font-size: 24px; display: block; margin-bottom: 8px; color: var(--text-faint);"></i>
          Select a clip on the timeline to edit Effect Controls
        </div>
      `;
      return;
    }

    const isAdjustment = clip.is_adjustment || (this.project.media_pool[clip.media_id]?.media_type === "Adjustment");
    const media = this.project.media_pool[clip.media_id];
    const isVideo = isAdjustment || media?.media_type === "Video" || media?.media_type === "Image";
    const hasAudio = media?.has_audio ?? false;

    const clipDuration = Math.max(0.001, clip.timeline_out - clip.timeline_in);
    const localPlayhead = Math.max(0, Math.min(clipDuration, this.playhead - clip.timeline_in));
    const isWithinClip = this.playhead >= clip.timeline_in - 0.01 && this.playhead <= clip.timeline_out + 0.01;
    const playheadPct = Math.max(0, Math.min(100, (localPlayhead / clipDuration) * 100));

    const transform = this.getClipTransformAtTime(clip, this.playhead);
    const volume = this.getClipVolumeAtTime(clip, this.playhead);
    const keyframes = clip.keyframes || [];

    const anchorKfs = keyframes.filter((k) => k.property === "anchor_x" || k.property === "anchor_y");
    const scaleKfs = keyframes.filter((k) => k.property === "scale");
    const rotKfs = keyframes.filter((k) => k.property === "rotation");
    const opacityKfs = keyframes.filter((k) => k.property === "opacity");
    const volKfs = keyframes.filter((k) => k.property === "volume");

    const hasAnchorKfs = anchorKfs.length > 0;
    const hasScaleKfs = scaleKfs.length > 0;
    const hasRotKfs = rotKfs.length > 0;
    const hasOpacityKfs = opacityKfs.length > 0;
    const hasVolKfs = volKfs.length > 0;

    const isOnAnchorKf = anchorKfs.some((k) => Math.abs(k.time - this.playhead) < 0.04);
    const isOnScaleKf = scaleKfs.some((k) => Math.abs(k.time - this.playhead) < 0.04);
    const isOnRotKf = rotKfs.some((k) => Math.abs(k.time - this.playhead) < 0.04);
    const isOnVolKf = volKfs.some((k) => Math.abs(k.time - this.playhead) < 0.04);

    const clipTitle = isAdjustment ? "Adjustment Layer" : (media ? media.file_name : "Clip");

    container.innerHTML = `
      <div class="premiere-effect-controls">
        <!-- Topbar: Master * Clip Name & Timecodes -->
        <div class="pr-fx-topbar">
          <div class="pr-fx-clip-selector" title="${clipTitle}">
            <span class="pr-fx-master-label">Master *</span>
            <span class="pr-fx-clip-name">${clipTitle}</span>
          </div>
          <div class="pr-fx-timecodes">
            <span class="pr-fx-current-tc" id="pr-fx-cur-tc">${this.formatTimecode(localPlayhead)}</span>
            <span class="pr-fx-dur-tc">/ ${this.formatTimecode(clipDuration)}</span>
          </div>
        </div>

        <!-- Two-column split: Parameter Tree + Splitter + Mini Timeline Graph -->
        <div class="pr-fx-split-body">
          <!-- Left Column: Tree of Effects -->
          <div class="pr-fx-tree-col">
            <div class="pr-tree-header-area">
              <i class="bi bi-sliders" style="margin-right: 6px; font-size: 11px;"></i> Properties
            </div>
            <div class="pr-fx-tree-body" id="pr-fx-tree-body">
              ${isVideo ? `
                <div class="pr-fx-group-title">Video</div>
                <div class="pr-fx-effect-box">
                  <div class="pr-fx-effect-header">
                    <i class="bi bi-chevron-down pr-fx-fold"></i>
                    <span class="pr-fx-badge">fx</span>
                    <span class="pr-fx-effect-title">Motion</span>
                  </div>

                  <!-- Position / Anchor Point Row -->
                  <div class="pr-fx-prop-row">
                    <div class="pr-fx-prop-left">
                      <button class="pr-fx-stopwatch ${hasAnchorKfs ? "active" : ""}" id="pr-stopwatch-anchor" title="${hasAnchorKfs ? "Disable Anchor Keyframing" : "Enable Anchor Keyframing"}">
                        <i class="bi ${hasAnchorKfs ? "bi-stopwatch-fill" : "bi-stopwatch"}"></i>
                      </button>
                      <span class="pr-fx-prop-name">Anchor</span>
                    </div>
                    <div class="pr-fx-prop-val-wrap">
                      <span class="pr-fx-num-scrub" id="pr-val-anchor-x" data-prop="anchorX" title="Drag to scrub (Shift for 0.1), Click to edit">${(transform.anchorX * 100).toFixed(1)}%</span>
                      <span class="pr-fx-num-scrub" id="pr-val-anchor-y" data-prop="anchorY" title="Drag to scrub (Shift for 0.1), Click to edit">${(transform.anchorY * 100).toFixed(1)}%</span>
                    </div>
                    ${hasAnchorKfs ? `
                      <div class="pr-fx-prop-kf-nav">
                        <button class="pr-fx-nav-arrow" id="pr-kf-prev-anchor" title="Previous Keyframe"><i class="bi bi-caret-left-fill"></i></button>
                        <button class="pr-fx-nav-diamond ${isOnAnchorKf ? "active" : ""}" id="pr-kf-toggle-anchor" title="Add/Remove Keyframe at Playhead">
                          <i class="bi ${isOnAnchorKf ? "bi-diamond-fill" : "bi-diamond"}"></i>
                        </button>
                        <button class="pr-fx-nav-arrow" id="pr-kf-next-anchor" title="Next Keyframe"><i class="bi bi-caret-right-fill"></i></button>
                      </div>
                    ` : ""}
                    <button class="pr-fx-reset-btn" id="pr-reset-anchor" title="Reset Anchor Point to 50%"><i class="bi bi-arrow-counterclockwise"></i></button>
                  </div>

                  <!-- Scale Row -->
                  <div class="pr-fx-prop-row">
                    <div class="pr-fx-prop-left">
                      <button class="pr-fx-stopwatch ${hasScaleKfs ? "active" : ""}" id="pr-stopwatch-scale" title="${hasScaleKfs ? "Disable Scale Keyframing" : "Enable Scale Keyframing"}">
                        <i class="bi ${hasScaleKfs ? "bi-stopwatch-fill" : "bi-stopwatch"}"></i>
                      </button>
                      <span class="pr-fx-prop-name">Scale</span>
                    </div>
                    <div class="pr-fx-prop-val-wrap">
                      <span class="pr-fx-num-scrub" id="pr-val-scale" data-prop="scale" title="Drag to scrub (Shift for 0.1), Click to edit">${(transform.scale * 100).toFixed(1)}%</span>
                    </div>
                    ${hasScaleKfs ? `
                      <div class="pr-fx-prop-kf-nav">
                        <button class="pr-fx-nav-arrow" id="pr-kf-prev-scale" title="Previous Keyframe"><i class="bi bi-caret-left-fill"></i></button>
                        <button class="pr-fx-nav-diamond ${isOnScaleKf ? "active" : ""}" id="pr-kf-toggle-scale" title="Add/Remove Keyframe at Playhead">
                          <i class="bi ${isOnScaleKf ? "bi-diamond-fill" : "bi-diamond"}"></i>
                        </button>
                        <button class="pr-fx-nav-arrow" id="pr-kf-next-scale" title="Next Keyframe"><i class="bi bi-caret-right-fill"></i></button>
                      </div>
                    ` : ""}
                    <button class="pr-fx-reset-btn" id="pr-reset-scale" title="Reset Scale to 100%"><i class="bi bi-arrow-counterclockwise"></i></button>
                  </div>

                  <!-- Rotation Row -->
                  <div class="pr-fx-prop-row">
                    <div class="pr-fx-prop-left">
                      <button class="pr-fx-stopwatch ${hasRotKfs ? "active" : ""}" id="pr-stopwatch-rotation" title="${hasRotKfs ? "Disable Rotation Keyframing" : "Enable Rotation Keyframing"}">
                        <i class="bi ${hasRotKfs ? "bi-stopwatch-fill" : "bi-stopwatch"}"></i>
                      </button>
                      <span class="pr-fx-prop-name">Rotation</span>
                    </div>
                    <div class="pr-fx-prop-val-wrap">
                      <span class="pr-fx-num-scrub" id="pr-val-rotation" data-prop="rotation" title="Drag to scrub (Shift for 0.1), Click to edit">${transform.rotation.toFixed(1)}°</span>
                    </div>
                    ${hasRotKfs ? `
                      <div class="pr-fx-prop-kf-nav">
                        <button class="pr-fx-nav-arrow" id="pr-kf-prev-rot" title="Previous Keyframe"><i class="bi bi-caret-left-fill"></i></button>
                        <button class="pr-fx-nav-diamond ${isOnRotKf ? "active" : ""}" id="pr-kf-toggle-rot" title="Add/Remove Keyframe at Playhead">
                          <i class="bi ${isOnRotKf ? "bi-diamond-fill" : "bi-diamond"}"></i>
                        </button>
                        <button class="pr-fx-nav-arrow" id="pr-kf-next-rot" title="Next Keyframe"><i class="bi bi-caret-right-fill"></i></button>
                      </div>
                    ` : ""}
                    <button class="pr-fx-reset-btn" id="pr-reset-rotation" title="Reset Rotation to 0°"><i class="bi bi-arrow-counterclockwise"></i></button>
                  </div>
                </div>

                <!-- Opacity Row -->
                <div class="pr-fx-effect-box">
                  <div class="pr-fx-effect-header">
                    <i class="bi bi-chevron-down pr-fx-fold"></i>
                    <span class="pr-fx-badge">fx</span>
                    <span class="pr-fx-effect-title">Opacity</span>
                  </div>
                  <div class="pr-fx-prop-row">
                    <div class="pr-fx-prop-left">
                      <button class="pr-fx-stopwatch ${hasOpacityKfs ? "active" : ""}" id="pr-stopwatch-opacity" title="Toggle Opacity Keyframing"><i class="bi ${hasOpacityKfs ? "bi-stopwatch-fill" : "bi-stopwatch"}"></i></button>
                      <span class="pr-fx-prop-name">Opacity</span>
                    </div>
                    <div class="pr-fx-prop-val-wrap">
                      <span class="pr-fx-num-scrub" id="pr-val-opacity">${clip.enabled ? "100%" : "0%"}</span>
                    </div>
                    <button class="pr-fx-reset-btn" id="pr-reset-opacity" title="Reset Opacity to 100%"><i class="bi bi-arrow-counterclockwise"></i></button>
                  </div>
                </div>
              ` : ""}

              <!-- Audio Section -->
              ${hasAudio || !isVideo ? `
                <div class="pr-fx-group-title">Audio</div>
                <div class="pr-fx-effect-box">
                  <div class="pr-fx-effect-header">
                    <i class="bi bi-chevron-down pr-fx-fold"></i>
                    <span class="pr-fx-badge">fx</span>
                    <span class="pr-fx-effect-title">Volume</span>
                  </div>
                  <div class="pr-fx-prop-row">
                    <div class="pr-fx-prop-left">
                      <button class="pr-fx-stopwatch ${hasVolKfs ? "active" : ""}" id="pr-stopwatch-volume" title="${hasVolKfs ? "Disable Volume Keyframing" : "Enable Volume Keyframing"}"><i class="bi ${hasVolKfs ? "bi-stopwatch-fill" : "bi-stopwatch"}"></i></button>
                      <span class="pr-fx-prop-name">Level</span>
                    </div>
                    <div class="pr-fx-prop-val-wrap">
                      <span class="pr-fx-num-scrub" id="pr-val-volume" data-prop="volume" title="Drag to scrub (Shift for 0.1), Click to edit">${Math.round(volume * 100)}%</span>
                    </div>
                    ${hasVolKfs ? `
                      <div class="pr-fx-prop-kf-nav">
                        <button class="pr-fx-nav-arrow" id="pr-kf-prev-volume" title="Previous Keyframe"><i class="bi bi-caret-left-fill"></i></button>
                        <button class="pr-fx-nav-diamond ${isOnVolKf ? "active" : ""}" id="pr-kf-toggle-volume" title="Add/Remove Keyframe at Playhead">
                          <i class="bi ${isOnVolKf ? "bi-diamond-fill" : "bi-diamond"}"></i>
                        </button>
                        <button class="pr-fx-nav-arrow" id="pr-kf-next-volume" title="Next Keyframe"><i class="bi bi-caret-right-fill"></i></button>
                      </div>
                    ` : ""}
                    <button class="pr-fx-reset-btn" id="pr-reset-volume" title="Reset Volume to 100%"><i class="bi bi-arrow-counterclockwise"></i></button>
                  </div>
                </div>
              ` : ""}
            </div>
          </div>

          <!-- Column Resizer Splitter -->
          <div class="pr-fx-splitter" id="resizer-fx-split" title="Drag to resize Effect Controls columns"></div>

          <!-- Right Column: Mini-Timeline Keyframe Graph Area -->
          <div class="pr-fx-timeline-col" id="pr-mini-timeline-area">
            <!-- Mini Ruler with clip banner (matching height 26px with left tree header) -->
            <div class="pr-mini-header-area">
              <div class="pr-mini-clip-banner" title="${clipTitle}">
                ${clipTitle}
              </div>
            </div>

            <!-- Mini Rows for keyframe diamonds (vertically aligned with left tree rows) -->
            <div class="pr-mini-rows-container" id="pr-mini-rows-container">
              <!-- Playhead Line -->
              <div class="pr-mini-playhead-line" id="pr-mini-playhead" style="left: ${playheadPct}%; display: ${isWithinClip ? "block" : "none"};">
                <div class="pr-mini-playhead-head"></div>
              </div>

              ${isVideo ? `
                <div class="pr-mini-group-spacer"></div>
                <div class="pr-mini-header-spacer"></div>
                <!-- Anchor Row Diamonds -->
                <div class="pr-mini-kf-row" data-row="anchor">
                  ${(() => {
                    const uniqueTimes = Array.from(new Set(anchorKfs.map((k) => k.time))).sort((a, b) => a - b);
                    return uniqueTimes.map((t) => {
                      const pct = Math.max(0, Math.min(100, ((t - clip.timeline_in) / clipDuration) * 100));
                      const isActive = Math.abs(t - this.playhead) < 0.04;
                      const matchingKf = anchorKfs.find((k) => k.time === t);
                      return `<div class="pr-kf-diamond ${isActive ? "active" : ""}" style="left: clamp(5px, ${pct}%, calc(100% - 5px));" data-kf-id="${matchingKf?.id || ""}" data-time="${t}" data-prop="anchor" title="Anchor Keyframe at ${this.formatTimecode(t - clip.timeline_in)} (Click to jump)"></div>`;
                    }).join("");
                  })()}
                </div>
                <!-- Scale Row Diamonds -->
                <div class="pr-mini-kf-row" data-row="scale">
                  ${scaleKfs.map((k) => {
                    const pct = Math.max(0, Math.min(100, ((k.time - clip.timeline_in) / clipDuration) * 100));
                    const isActive = Math.abs(k.time - this.playhead) < 0.04;
                    return `<div class="pr-kf-diamond ${isActive ? "active" : ""}" style="left: clamp(5px, ${pct}%, calc(100% - 5px));" data-kf-id="${k.id}" data-time="${k.time}" data-prop="scale" title="Scale: ${(k.value * 100).toFixed(1)}% (Click to jump)"></div>`;
                  }).join("")}
                </div>
                <!-- Rotation Row Diamonds -->
                <div class="pr-mini-kf-row" data-row="rotation">
                  ${rotKfs.map((k) => {
                    const pct = Math.max(0, Math.min(100, ((k.time - clip.timeline_in) / clipDuration) * 100));
                    const isActive = Math.abs(k.time - this.playhead) < 0.04;
                    return `<div class="pr-kf-diamond ${isActive ? "active" : ""}" style="left: clamp(5px, ${pct}%, calc(100% - 5px));" data-kf-id="${k.id}" data-time="${k.time}" data-prop="rotation" title="Rotation: ${k.value.toFixed(1)}° (Click to jump)"></div>`;
                  }).join("")}
                </div>
                <div class="pr-mini-header-spacer"></div>
                <div class="pr-mini-kf-row" data-row="opacity">
                  ${opacityKfs.map((k) => {
                    const pct = Math.max(0, Math.min(100, ((k.time - clip.timeline_in) / clipDuration) * 100));
                    const isActive = Math.abs(k.time - this.playhead) < 0.04;
                    return `<div class="pr-kf-diamond ${isActive ? "active" : ""}" style="left: clamp(5px, ${pct}%, calc(100% - 5px));" data-kf-id="${k.id}" data-time="${k.time}" data-prop="opacity" title="Opacity: ${(k.value * 100).toFixed(0)}% (Click to jump)"></div>`;
                  }).join("")}
                </div>
              ` : ""}

              ${hasAudio || !isVideo ? `
                <div class="pr-mini-group-spacer"></div>
                <div class="pr-mini-header-spacer"></div>
                <div class="pr-mini-kf-row" data-row="volume">
                  ${volKfs.map((k) => {
                    const pct = Math.max(0, Math.min(100, ((k.time - clip.timeline_in) / clipDuration) * 100));
                    const isActive = Math.abs(k.time - this.playhead) < 0.04;
                    return `<div class="pr-kf-diamond ${isActive ? "active" : ""}" style="left: clamp(5px, ${pct}%, calc(100% - 5px));" data-kf-id="${k.id}" data-time="${k.time}" data-prop="volume" title="Volume: ${(k.value * 100).toFixed(0)}% (Click to jump)"></div>`;
                  }).join("")}
                </div>
              ` : ""}
            </div>
          </div>
        </div>
      </div>
    `;

    this.wireEffectControlsEvents(clip);
  }

  wireEffectControlsEvents(clip: Clip) {
    // 0. Synchronize vertical scroll between left tree body and right mini rows
    const treeBody = document.getElementById("pr-fx-tree-body");
    const miniRows = document.getElementById("pr-mini-rows-container");
    if (treeBody && miniRows) {
      treeBody.addEventListener("scroll", () => {
        miniRows.scrollTop = treeBody.scrollTop;
      });
    }

    // 1. Column splitter (#resizer-fx-split)
    const fxSplitter = document.getElementById("resizer-fx-split");
    if (fxSplitter) {
      let isDragging = false;
      let startX = 0;
      let startWidth = 220;

      fxSplitter.addEventListener("mousedown", (e) => {
        isDragging = true;
        startX = e.clientX;
        const curTreeWidthStr = getComputedStyle(document.documentElement).getPropertyValue("--fx-tree-width") || "220px";
        startWidth = parseInt(curTreeWidthStr) || 220;
        fxSplitter.classList.add("resizing");
        e.preventDefault();
        e.stopPropagation();
      });

      const onMouseMove = (e: MouseEvent) => {
        if (!isDragging) return;
        const dx = e.clientX - startX;
        const newWidth = Math.max(160, Math.min(420, startWidth + dx));
        document.documentElement.style.setProperty("--fx-tree-width", `${newWidth}px`);
        localStorage.setItem("axion-fx-tree-width", `${newWidth}px`);
      };

      const onMouseUp = () => {
        if (isDragging) {
          isDragging = false;
          fxSplitter.classList.remove("resizing");
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", onMouseUp);
        }
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    }

    // 2. Mini-timeline scrubber
    const miniTimeline = document.getElementById("pr-mini-timeline-area");
    if (miniTimeline) {
      let miniScrubRafId: number | null = null;
      const handleMiniScrub = (e: MouseEvent) => {
        const rect = miniTimeline.getBoundingClientRect();
        if (rect.width <= 0) return;
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const pct = x / rect.width;
        const clipDuration = clip.timeline_out - clip.timeline_in;
        const targetTime = clip.timeline_in + pct * clipDuration;

        this.playhead = Math.max(0, targetTime);
        this.updatePlayheadPosition();

        if (miniScrubRafId == null) {
          miniScrubRafId = requestAnimationFrame(() => {
            miniScrubRafId = null;
            this.renderCurrentFrame(true);
          });
        }
      };

      miniTimeline.addEventListener("mousedown", (e) => {
        if ((e.target as HTMLElement).closest(".pr-kf-diamond")) return;
        if (this.isPlaying) {
          this.togglePlayback();
        }
        this.switchMonitorMode("program");
        this.isScrubbing = true;
        handleMiniScrub(e);
        const onMouseMove = (moveEvent: MouseEvent) => handleMiniScrub(moveEvent);
        const onMouseUp = () => {
          this.isScrubbing = false;
          if (miniScrubRafId != null) {
            cancelAnimationFrame(miniScrubRafId);
            miniScrubRafId = null;
          }
          this.renderCurrentFrame(false);
          window.removeEventListener("mousemove", onMouseMove);
          window.removeEventListener("mouseup", onMouseUp);
        };
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseup", onMouseUp);
      });
    }

    // 3. Keyframe Diamond clicks (jump or delete)
    document.querySelectorAll<HTMLElement>(".pr-kf-diamond").forEach((d) => {
      d.addEventListener("click", (e) => {
        e.stopPropagation();
        const time = parseFloat(d.dataset.time || "0");
        this.seek(time);
      });
      d.addEventListener("contextmenu", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const kfId = d.dataset.kfId;
        const time = parseFloat(d.dataset.time || "-999");
        const prop = d.dataset.prop;
        try {
          const liveClip = this.findClipById(clip.id);
          if (liveClip) {
            if (prop === "anchor") {
              const matching = liveClip.keyframes?.filter((k) => (k.property === "anchor_x" || k.property === "anchor_y") && Math.abs(k.time - time) < 0.033) || [];
              for (const m of matching) {
                await invoke("delete_keyframe", { clipId: clip.id, keyframeId: m.id });
              }
            } else if (kfId) {
              await invoke("delete_keyframe", { clipId: clip.id, keyframeId: kfId });
            }
          }
          await this.fetchProject();
          this.renderTimeline();
          this.renderInspector();
          this.renderEffectControls();
          this.renderCurrentFrame();
        } catch (err) {
          console.error("Failed to delete keyframe:", err);
        }
      });
    });

    // 4. Independent Stopwatch buttons per property
    document.getElementById("pr-stopwatch-scale")?.addEventListener("click", async () => {
      const liveClip = this.findClipById(clip.id);
      if (!liveClip) return;
      const hasScale = liveClip.keyframes?.some((k) => k.property === "scale") ?? false;
      if (hasScale) {
        const confirmed = await this.showConfirm(
          "Disable Scale Keyframing?",
          "This will delete existing keyframes for Scale and retain the current scale value. Continue?",
          "warning"
        );
        if (confirmed) {
          await invoke("clear_property_keyframes", { clipId: liveClip.id, property: "scale" });
          await this.fetchProject();
          this.renderTimeline();
          this.renderInspector();
          this.renderEffectControls();
          this.renderCurrentFrame();
        }
      } else {
        const curScale = this.getClipTransformAtTime(liveClip, this.playhead).scale;
        await invoke("add_or_update_keyframe", {
          clipId: liveClip.id,
          property: "scale",
          time: this.playhead,
          value: curScale,
        });
        await this.fetchProject();
        this.renderTimeline();
        this.renderInspector();
        this.renderEffectControls();
        this.renderCurrentFrame();
      }
    });

    document.getElementById("pr-stopwatch-rotation")?.addEventListener("click", async () => {
      const liveClip = this.findClipById(clip.id);
      if (!liveClip) return;
      const hasRot = liveClip.keyframes?.some((k) => k.property === "rotation") ?? false;
      if (hasRot) {
        const confirmed = await this.showConfirm(
          "Disable Rotation Keyframing?",
          "This will delete existing keyframes for Rotation and retain the current rotation value. Continue?",
          "warning"
        );
        if (confirmed) {
          await invoke("clear_property_keyframes", { clipId: liveClip.id, property: "rotation" });
          await this.fetchProject();
          this.renderTimeline();
          this.renderInspector();
          this.renderEffectControls();
          this.renderCurrentFrame();
        }
      } else {
        const curRot = this.getClipTransformAtTime(liveClip, this.playhead).rotation;
        await invoke("add_or_update_keyframe", {
          clipId: liveClip.id,
          property: "rotation",
          time: this.playhead,
          value: curRot,
        });
        await this.fetchProject();
        this.renderTimeline();
        this.renderInspector();
        this.renderEffectControls();
        this.renderCurrentFrame();
      }
    });

    document.getElementById("pr-stopwatch-anchor")?.addEventListener("click", async () => {
      const liveClip = this.findClipById(clip.id);
      if (!liveClip) return;
      const hasAnchor = liveClip.keyframes?.some((k) => k.property === "anchor_x" || k.property === "anchor_y") ?? false;
      if (hasAnchor) {
        const confirmed = await this.showConfirm(
          "Disable Anchor Keyframing?",
          "This will delete existing keyframes for Anchor and retain the current anchor position. Continue?",
          "warning"
        );
        if (confirmed) {
          await invoke("clear_property_keyframes", { clipId: liveClip.id, property: "anchor_x" });
          await invoke("clear_property_keyframes", { clipId: liveClip.id, property: "anchor_y" });
          await this.fetchProject();
          this.renderTimeline();
          this.renderInspector();
          this.renderEffectControls();
          this.renderCurrentFrame();
        }
      } else {
        const cur = this.getClipTransformAtTime(liveClip, this.playhead);
        await invoke("add_or_update_keyframe", {
          clipId: liveClip.id,
          property: "anchor_x",
          time: this.playhead,
          value: cur.anchorX,
        });
        await invoke("add_or_update_keyframe", {
          clipId: liveClip.id,
          property: "anchor_y",
          time: this.playhead,
          value: cur.anchorY,
        });
        await this.fetchProject();
        this.renderTimeline();
        this.renderInspector();
        this.renderEffectControls();
        this.renderCurrentFrame();
      }
    });

    document.getElementById("pr-stopwatch-volume")?.addEventListener("click", async () => {
      const liveClip = this.findClipById(clip.id);
      if (!liveClip) return;
      const hasVol = liveClip.keyframes?.some((k) => k.property === "volume") ?? false;
      if (hasVol) {
        const confirmed = await this.showConfirm(
          "Disable Volume Keyframing?",
          "This will delete existing keyframes for Level/Volume and retain the current volume. Continue?",
          "warning"
        );
        if (confirmed) {
          await invoke("clear_property_keyframes", { clipId: liveClip.id, property: "volume" });
          await this.fetchProject();
          this.renderTimeline();
          this.renderInspector();
          this.renderEffectControls();
          this.renderCurrentFrame();
        }
      } else {
        const curVol = this.getClipVolumeAtTime(liveClip, this.playhead);
        await invoke("add_or_update_keyframe", {
          clipId: liveClip.id,
          property: "volume",
          time: this.playhead,
          value: curVol,
        });
        await this.fetchProject();
        this.renderTimeline();
        this.renderInspector();
        this.renderEffectControls();
        this.renderCurrentFrame();
      }
    });

    // 5. Keyframe Navigation Buttons (◀ ◆ ▶) per property
    const wireNav = (
      prevId: string,
      toggleId: string,
      nextId: string,
      props: string[],
      targetProp: "scale" | "rotation" | "anchor" | "volume"
    ) => {
      document.getElementById(prevId)?.addEventListener("click", () => {
        const c = this.findClipById(clip.id);
        if (c) this.jumpToPreviousKeyframe(c, props);
      });
      document.getElementById(nextId)?.addEventListener("click", () => {
        const c = this.findClipById(clip.id);
        if (c) this.jumpToNextKeyframe(c, props);
      });
      document.getElementById(toggleId)?.addEventListener("click", () => {
        const c = this.findClipById(clip.id);
        if (c) this.toggleKeyframeAtPlayhead(c, targetProp);
      });
    };

    wireNav("pr-kf-prev-anchor", "pr-kf-toggle-anchor", "pr-kf-next-anchor", ["anchor_x", "anchor_y"], "anchor");
    wireNav("pr-kf-prev-scale", "pr-kf-toggle-scale", "pr-kf-next-scale", ["scale"], "scale");
    wireNav("pr-kf-prev-rot", "pr-kf-toggle-rot", "pr-kf-next-rot", ["rotation"], "rotation");
    wireNav("pr-kf-prev-volume", "pr-kf-toggle-volume", "pr-kf-next-volume", ["volume"], "volume");

    // 6. Scrubbing & Click-to-edit values with Shift=0.1 precision
    this.attachNumericScrubEdit(
      document.getElementById("pr-val-scale"),
      () => this.getClipTransformAtTime(this.findClipById(clip.id) || clip, this.playhead).scale,
      (val, isLive) => {
        if (isLive) this.applyLiveTransform(clip.id, "scale", val);
        else this.commitTransform(clip.id, "scale", val);
      },
      (val) => `${(val * 100).toFixed(1)}%`,
      { min: 0.05, max: 10.0, isPercent: true }
    );

    this.attachNumericScrubEdit(
      document.getElementById("pr-val-rotation"),
      () => this.getClipTransformAtTime(this.findClipById(clip.id) || clip, this.playhead).rotation,
      (val, isLive) => {
        if (isLive) this.applyLiveTransform(clip.id, "rotation", val);
        else this.commitTransform(clip.id, "rotation", val);
      },
      (val) => `${val.toFixed(1)}°`,
      { min: -3600, max: 3600, isDegrees: true }
    );

    this.attachNumericScrubEdit(
      document.getElementById("pr-val-anchor-x"),
      () => this.getClipTransformAtTime(this.findClipById(clip.id) || clip, this.playhead).anchorX,
      (val, isLive) => {
        if (isLive) this.applyLiveTransform(clip.id, "anchorX", val);
        else this.commitTransform(clip.id, "anchorX", val);
      },
      (val) => `${(val * 100).toFixed(1)}%`,
      { min: -1.0, max: 2.0, isPercent: true }
    );

    this.attachNumericScrubEdit(
      document.getElementById("pr-val-anchor-y"),
      () => this.getClipTransformAtTime(this.findClipById(clip.id) || clip, this.playhead).anchorY,
      (val, isLive) => {
        if (isLive) this.applyLiveTransform(clip.id, "anchorY", val);
        else this.commitTransform(clip.id, "anchorY", val);
      },
      (val) => `${(val * 100).toFixed(1)}%`,
      { min: -1.0, max: 2.0, isPercent: true }
    );

    this.attachNumericScrubEdit(
      document.getElementById("pr-val-volume"),
      () => this.getClipVolumeAtTime(this.findClipById(clip.id) || clip, this.playhead),
      async (val, isLive) => {
        const liveClip = this.findClipById(clip.id);
        if (!liveClip) return;
        const prEl = document.getElementById("pr-val-volume");
        if (prEl) prEl.textContent = `${Math.round(val * 100)}%`;

        const hasVolKfs = liveClip.keyframes?.some((k) => k.property === "volume") ?? false;
        if (!isLive) {
          if (hasVolKfs) {
            await invoke("add_or_update_keyframe", {
              clipId: liveClip.id,
              property: "volume",
              time: this.playhead,
              value: val,
            });
            await this.fetchProject();
          } else {
            liveClip.volume = val;
            await invoke("set_clip_volume", { clipId: clip.id, volume: val });
            await this.fetchProject();
          }
          this.renderInspector();
          this.renderEffectControls();
        }
      },
      (val) => `${Math.round(val * 100)}%`,
      { min: 0.0, max: 2.0, isPercent: true }
    );

    // 7. Reset buttons (↺)
    document.getElementById("pr-reset-scale")?.addEventListener("click", () => {
      this.commitTransform(clip.id, "scale", 1.0);
    });
    document.getElementById("pr-reset-rotation")?.addEventListener("click", () => {
      this.commitTransform(clip.id, "rotation", 0.0);
    });
    document.getElementById("pr-reset-anchor")?.addEventListener("click", () => {
      this.commitTransform(clip.id, "anchorX", 0.5);
      this.commitTransform(clip.id, "anchorY", 0.5);
    });
    document.getElementById("pr-reset-opacity")?.addEventListener("click", () => {
      this.setClipEnabled(clip.id, true);
    });
    document.getElementById("pr-reset-volume")?.addEventListener("click", async () => {
      const liveClip = this.findClipById(clip.id);
      if (liveClip) liveClip.volume = 1.0;
      await invoke("set_clip_volume", { clipId: clip.id, volume: 1.0 });
      const hasVol = clip.keyframes?.some((k) => k.property === "volume") ?? false;
      if (hasVol) {
        await invoke("clear_property_keyframes", { clipId: clip.id, property: "volume" });
      }
      await this.fetchProject();
      this.renderInspector();
      this.renderEffectControls();
      this.renderCurrentFrame();
    });
  }

  setClipEnabled(clipId: string, enabled: boolean) {
    const clip = this.findClipById(clipId);
    if (!clip) return;

    // 1. Immediate local in-memory mutation
    clip.enabled = enabled;

    // 2. High-performance direct DOM mutation (O(1), zero layout reflow / no innerHTML rebuild)
    const clipElements = document.querySelectorAll<HTMLElement>(
      `[data-clip-id="${clipId}"], [data-parent-video-clip-id="${clipId}"]`
    );
    clipElements.forEach((el) => {
      if (enabled) {
        el.classList.remove("disabled");
      } else {
        el.classList.add("disabled");
      }
    });

    // 3. Update inspector checkbox if currently inspecting this clip
    const enabledCheck = document.getElementById("inspector-clip-enabled") as HTMLInputElement | null;
    if (enabledCheck && this.selectedClipIds.has(clipId)) {
      enabledCheck.checked = enabled;
    }

    // 4. If clip is audio or video with audio and disabled during playback, pause its sound
    if (!enabled && this.isPlaying) {
      const audioEl = this.clipAudioElements.get(clipId);
      if (audioEl && !audioEl.paused) {
        audioEl.pause();
      }
    }

    // 5. Instantly refresh the program monitor canvas
    this.renderCurrentFrame(false);

    // 6. Asynchronously persist state to Rust backend without blocking UI thread
    invoke("set_clip_enabled", { clipId, enabled }).catch((err) => {
      console.error("Failed to persist clip enabled state:", err);
    });
  }

  toggleClipEnabled(targetClipId?: string) {
    const id = targetClipId || Array.from(this.selectedClipIds)[0];
    if (!id) return;
    const clip = this.findClipById(id);
    if (!clip) return;
    this.setClipEnabled(id, !clip.enabled);
  }

  toggleSelectedClipsEnabled() {
    if (this.selectedClipIds.size === 0) return;
    const firstId = Array.from(this.selectedClipIds)[0];
    const firstClip = this.findClipById(firstId);
    const targetState = firstClip ? !firstClip.enabled : true;

    for (const clipId of this.selectedClipIds) {
      this.setClipEnabled(clipId, targetState);
    }
  }

  seek(timeSec: number) {
    if (this.previewMode === "source") {
      this.sourcePlayhead = Math.max(0, timeSec);
      this.renderCurrentFrame();
    } else {
      this.playhead = Math.max(0, timeSec);
      this.updatePlayheadPosition();
      this.renderCurrentFrame();
    }
  }

  stepFrame(deltaFrames: number) {
    const fps = this.project?.fps || 30.0;
    const deltaSec = deltaFrames / fps;
    this.seek((this.previewMode === "source" ? this.sourcePlayhead : this.playhead) + deltaSec);
  }

  toggleSnapping() {
    this.isSnapping = !this.isSnapping;
    this.snapBtn?.classList.toggle("active", this.isSnapping);
  }

  togglePlayback() {
    this.isPlaying = !this.isPlaying;
    this.playIcon.className = this.isPlaying ? "bi bi-pause-fill" : "bi bi-play-fill";

    if (this.isPlaying) {
      if (this.previewMode === "source") {
        const maxSourceTime = this.previewSourceAsset?.duration_seconds || 0;
        if (maxSourceTime > 0 && this.sourcePlayhead >= maxSourceTime) {
          this.seek(0);
        }
      } else {
        const hasInOut = this.markIn !== null && this.markOut !== null && this.markOut > this.markIn;
        const maxTimelineTime = this.getTimelineMaxTime();
        const rangeStart = hasInOut ? this.markIn! : 0;
        const rangeEnd = hasInOut ? this.markOut! : maxTimelineTime;

        if (hasInOut) {
          // If starting playback outside or at the end of the In/Out range, start at markIn
          if (this.playhead >= rangeEnd || this.playhead < rangeStart) {
            this.seek(rangeStart);
          }
        } else if (maxTimelineTime > 0 && this.playhead >= maxTimelineTime) {
          this.seek(0);
        }
      }
      this.lastAnimTime = performance.now();
    } else {
      for (const elem of this.videoElements.values()) {
        if (!elem.paused) elem.pause();
      }
      for (const elem of this.clipAudioElements.values()) {
        if (!elem.paused) elem.pause();
      }
      if (this.sourceAudioElement && !this.sourceAudioElement.paused) {
        this.sourceAudioElement.pause();
      }
    }
  }

  updatePlayheadPosition() {
    const leftPx = this.playhead * this.pixelsPerSecond;
    this.playheadMarker.style.left = `${leftPx}px`;
    this.timecodeCurrent.textContent = this.formatTimecode(this.playhead);
    this.updateMiniPlayhead();

    if (this.isPlaying) {
      const scrollLeft = this.timelineScrollArea.scrollLeft;
      const clientWidth = this.timelineScrollArea.clientWidth;
      if (leftPx > scrollLeft + clientWidth - 40) {
        this.timelineScrollArea.scrollLeft = leftPx - 40;
      }
    }
  }

  setupAnimationLoop() {
    const loop = (now: number) => {
      if (this.isPlaying) {
        const dt = (now - this.lastAnimTime) / 1000.0;
        this.lastAnimTime = now;

        if (this.previewMode === "source") {
          this.sourcePlayhead += dt;
          const maxSourceTime = this.previewSourceAsset?.duration_seconds || 0;
          if (maxSourceTime > 0 && this.sourcePlayhead >= maxSourceTime) {
            if (this.isLooping) {
              this.seek(0);
              this.lastAnimTime = now;
            } else {
              this.seek(maxSourceTime);
              this.isPlaying = false;
              this.playIcon.className = "bi bi-play-fill";
              if (this.sourceAudioElement && !this.sourceAudioElement.paused) this.sourceAudioElement.pause();
              const vid = this.previewSourceAsset ? this.videoElements.get(this.previewSourceAsset.id) : null;
              if (vid && !vid.paused) vid.pause();
            }
          }
          this.timecodeCurrent.textContent = this.formatTimecode(this.sourcePlayhead);
        } else {
          this.playhead += dt;

          // Boundary checks: In/Out Work Area Range or Timeline End
          const hasInOut = this.markIn !== null && this.markOut !== null && this.markOut > this.markIn;
          const maxTimelineTime = this.getTimelineMaxTime();
          const rangeStart = hasInOut ? this.markIn! : 0;
          const rangeEnd = hasInOut ? this.markOut! : maxTimelineTime;

          if (rangeEnd > 0 && this.playhead >= rangeEnd) {
            if (this.isLooping) {
              this.seek(rangeStart);
              this.lastAnimTime = now;
            } else {
              this.seek(rangeEnd);
              this.isPlaying = false;
              this.playIcon.className = "bi bi-play-fill";
              for (const elem of this.videoElements.values()) {
                if (!elem.paused) elem.pause();
              }
              for (const elem of this.clipAudioElements.values()) {
                if (!elem.paused) elem.pause();
              }
              if (this.sourceAudioElement && !this.sourceAudioElement.paused) {
                this.sourceAudioElement.pause();
              }
            }
          }

          this.updatePlayheadPosition();
        }
        this.renderCurrentFrame();
      }

      requestAnimationFrame(loop);
    };

    requestAnimationFrame(loop);
  }

  // High performance, zero-lag render loop: decoupled video decoding and audio playback
  renderCurrentFrame(isScrubbing = false) {
    const ctx = this.ctx;
    const projectW = this.project?.width || 1920;
    const projectH = this.project?.height || 1080;

    // Dynamically synchronize canvas internal buffer with sequence resolution
    if (this.previewCanvas.width !== projectW || this.previewCanvas.height !== projectH) {
      this.previewCanvas.width = projectW;
      this.previewCanvas.height = projectH;
      this.previewCanvas.style.aspectRatio = `${projectW} / ${projectH}`;
    }

    const width = this.previewCanvas.width;
    const height = this.previewCanvas.height;

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);

    // MODE 1: Source asset preview
    if (this.previewMode === "source" && this.previewSourceAsset) {
      // Pause any timeline clip audio while in source preview
      for (const audio of this.clipAudioElements.values()) {
        if (!audio.paused) audio.pause();
      }

      const asset = this.previewSourceAsset;
      if (asset.media_type === "Video") {
        const video = this.videoElements.get(asset.id);
        if (video) {
          video.muted = true; // Video elements always muted for zero-latency frame decoding
          const fps = this.project?.fps || 30.0;
          const frameThreshold = 0.5 / fps;
          if (!this.isPlaying) {
            if (Math.abs(video.currentTime - this.sourcePlayhead) > frameThreshold) {
              if (video.seeking) {
                this.pendingVideoSeeks.set(asset.id, this.sourcePlayhead);
              } else {
                this.pendingVideoSeeks.delete(asset.id);
                video.currentTime = this.sourcePlayhead;
              }
            } else {
              this.pendingVideoSeeks.delete(asset.id);
            }
            if (!video.paused) video.pause();
          } else {
            if (Math.abs(video.currentTime - this.sourcePlayhead) > 0.35) {
              video.currentTime = this.sourcePlayhead;
            }
            if (video.paused) video.play().catch(() => {});
          }
          const mediaW = video.videoWidth || asset.width || projectW;
          const mediaH = video.videoHeight || asset.height || projectH;
          this.drawLetterboxed(video, mediaW, mediaH);
        }

        // Dedicated source audio playback
        if (asset.has_audio) {
          if (!this.sourceAudioElement || this.sourceAudioElement.dataset.assetId !== asset.id) {
            this.sourceAudioElement = new Audio(convertFileSrc(asset.original_path));
            this.sourceAudioElement.dataset.assetId = asset.id;
            this.sourceAudioElement.preload = "auto";
          }
          this.sourceAudioElement.volume = this.masterVolume;
          if (!this.isPlaying) {
            if (!isScrubbing && Math.abs(this.sourceAudioElement.currentTime - this.sourcePlayhead) > 0.04) {
              this.sourceAudioElement.currentTime = this.sourcePlayhead;
            }
            if (!this.sourceAudioElement.paused) this.sourceAudioElement.pause();
          } else {
            if (Math.abs(this.sourceAudioElement.currentTime - this.sourcePlayhead) > 0.35) {
              this.sourceAudioElement.currentTime = this.sourcePlayhead;
            }
            if (this.sourceAudioElement.paused) this.sourceAudioElement.play().catch(() => {});
          }
        }
      } else if (asset.media_type === "Image") {
        const img = this.imageElements.get(asset.id);
        if (img) {
          const mediaW = img.naturalWidth || asset.width || projectW;
          const mediaH = img.naturalHeight || asset.height || projectH;
          this.drawLetterboxed(img, mediaW, mediaH);
        }
      } else if (asset.media_type === "Audio") {
        if (!this.sourceAudioElement || this.sourceAudioElement.dataset.assetId !== asset.id) {
          this.sourceAudioElement = new Audio(convertFileSrc(asset.original_path));
          this.sourceAudioElement.dataset.assetId = asset.id;
          this.sourceAudioElement.preload = "auto";
        }
        this.sourceAudioElement.volume = this.masterVolume;
        if (!this.isPlaying) {
          if (!isScrubbing && Math.abs(this.sourceAudioElement.currentTime - this.sourcePlayhead) > 0.04) {
            this.sourceAudioElement.currentTime = this.sourcePlayhead;
          }
          if (!this.sourceAudioElement.paused) this.sourceAudioElement.pause();
        } else {
          if (Math.abs(this.sourceAudioElement.currentTime - this.sourcePlayhead) > 0.35) {
            this.sourceAudioElement.currentTime = this.sourcePlayhead;
          }
          if (this.sourceAudioElement.paused) this.sourceAudioElement.play().catch(() => {});
        }
      } else if (asset.media_type === "Adjustment") {
        ctx.fillStyle = "#0c0d11";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "rgba(99, 102, 241, 0.15)";
        ctx.fillRect(40, 40, width - 80, height - 80);
        ctx.strokeStyle = "rgba(99, 102, 241, 0.4)";
        ctx.lineWidth = 2;
        ctx.strokeRect(40, 40, width - 80, height - 80);
        ctx.fillStyle = "#a5b4fc";
        ctx.font = "bold 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Adjustment Layer (Transparent)", width / 2, height / 2 - 14);
        ctx.fillStyle = "#94a3b8";
        ctx.font = "13px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        ctx.fillText("Drag onto timeline or click Add to apply effects to underlying tracks", width / 2, height / 2 + 16);
      }
      return;
    }

    // MODE 2: Timeline Program Preview
    if (!this.project) return;

    if (this.sourceAudioElement && !this.sourceAudioElement.paused) {
      this.sourceAudioElement.pause();
    }

    // A. Render video tracks (from bottom V1 up to top V2, painter's algorithm)
    const reversedVideoTracks = [...this.project.timeline.video_tracks].reverse();
    const activeVideoAssetIds = new Set<string>();

    for (const track of reversedVideoTracks) {
      if (!track.visible) continue;

      const activeClip = track.clips.find(
        (c) => c.enabled && this.playhead >= c.timeline_in && this.playhead <= c.timeline_out
      );

      if (activeClip) {
        const isAdjustment = activeClip.is_adjustment || (this.project.media_pool[activeClip.media_id]?.media_type === "Adjustment");
        const transform = this.getClipTransformAtTime(activeClip, this.playhead);

        if (isAdjustment) {
          // Adjustment Layer: grabs the composite rendered so far (underneath layers), and transforms it!
          if (!this.scratchCanvas) {
            this.scratchCanvas = document.createElement("canvas");
            this.scratchCtx = this.scratchCanvas.getContext("2d");
          }
          if (this.scratchCanvas.width !== width || this.scratchCanvas.height !== height) {
            this.scratchCanvas.width = width;
            this.scratchCanvas.height = height;
          }
          if (this.scratchCtx) {
            this.scratchCtx.clearRect(0, 0, width, height);
            this.scratchCtx.drawImage(this.previewCanvas, 0, 0);
          }
          ctx.fillStyle = "#000000";
          ctx.fillRect(0, 0, width, height);
          this.drawTransformed(this.scratchCanvas, width, height, transform);
        } else {
          const asset = this.project.media_pool[activeClip.media_id];
          if (!asset) continue;

          if (asset.media_type === "Video") {
            activeVideoAssetIds.add(asset.id);
            const video = this.videoElements.get(asset.id);
            if (video) {
              video.muted = true; // Video elements always muted to decouple decoding from audio
              const clipOffset = (this.playhead - activeClip.timeline_in) * activeClip.speed;
              const sourceTime = activeClip.source_in + clipOffset;

              const fps = this.project?.fps || 30.0;
              const frameThreshold = 0.5 / fps;

              if (!this.isPlaying) {
                if (Math.abs(video.currentTime - sourceTime) > frameThreshold) {
                  if (video.seeking) {
                    this.pendingVideoSeeks.set(asset.id, sourceTime);
                  } else {
                    this.pendingVideoSeeks.delete(asset.id);
                    video.currentTime = sourceTime;
                  }
                } else {
                  this.pendingVideoSeeks.delete(asset.id);
                }
                if (!video.paused) video.pause();
              } else {
                // Resync only on drift > 0.35s to prevent any decoding frame-drops
                if (Math.abs(video.currentTime - sourceTime) > 0.35) {
                  video.currentTime = sourceTime;
                }
                if (video.paused) video.play().catch(() => {});
              }

              try {
                const mediaW = video.videoWidth || asset.width || projectW;
                const mediaH = video.videoHeight || asset.height || projectH;
                this.drawTransformed(video, mediaW, mediaH, transform);
              } catch {}
            }
          } else if (asset.media_type === "Image") {
            const img = this.imageElements.get(asset.id);
            if (img) {
              const mediaW = img.naturalWidth || asset.width || projectW;
              const mediaH = img.naturalHeight || asset.height || projectH;
              this.drawTransformed(img, mediaW, mediaH, transform);
            }
          }
        }
      }
    }

    // C. Subtitle & Caption Overlays (rendered directly on top of composited video frame)
    this.drawSubtitles(width, height);

    // Pause all inactive video elements and clear pending seeks
    for (const [id, video] of this.videoElements) {
      if (!activeVideoAssetIds.has(id)) {
        if (!video.paused) video.pause();
        this.pendingVideoSeeks.delete(id);
      }
    }

    // B. Audio Playback: Gather all clips that should produce audio right now
    // Find all video clips whose audio was separated into an audio track
    const separatedVideoClipIds = new Set<string>();
    for (const track of this.project.timeline.audio_tracks) {
      for (const clip of track.clips) {
        if (clip.linked_clip_id) {
          separatedVideoClipIds.add(clip.linked_clip_id);
        }
      }
    }

    const activeAudioClips: { clip: Clip; track: Track }[] = [];

    // 1. Clips on Audio Tracks
    for (const track of this.project.timeline.audio_tracks) {
      if (track.muted) continue;
      for (const clip of track.clips) {
        if (clip.enabled && this.playhead >= clip.timeline_in && this.playhead <= clip.timeline_out) {
          activeAudioClips.push({ clip, track });
        }
      }
    }

    // 2. Clips on Video Tracks (attached audio if not separated into an independent audio clip)
    const defaultAudioTrack = this.project.timeline.audio_tracks[0];
    for (const vTrack of this.project.timeline.video_tracks) {
      for (const clip of vTrack.clips) {
        if (clip.enabled && this.playhead >= clip.timeline_in && this.playhead <= clip.timeline_out) {
          const asset = this.project.media_pool[clip.media_id];
          if (asset && asset.has_audio && !separatedVideoClipIds.has(clip.id) && clip.linked_clip_id == null) {
            // Attached audio follows its assigned audio track for mute & volume control (hiding video track does not mute audio)
            const assignedTrackId = this.attachedAudioTrackMap.get(clip.id) || defaultAudioTrack?.id;
            const assignedAudioTrack = this.project.timeline.audio_tracks.find((t) => t.id === assignedTrackId) || defaultAudioTrack;
            if (assignedAudioTrack && !assignedAudioTrack.muted) {
              activeAudioClips.push({ clip, track: assignedAudioTrack });
            }
          }
        }
      }
    }

    const activeAudioClipIds = new Set<string>();

    for (const { clip, track } of activeAudioClips) {
      activeAudioClipIds.add(clip.id);
      let audio = this.clipAudioElements.get(clip.id);
      if (!audio) {
        const asset = this.project.media_pool[clip.media_id];
        if (asset) {
          audio = new Audio(convertFileSrc(asset.original_path));
          audio.preload = "auto";
          this.clipAudioElements.set(clip.id, audio);
        }
      }

      if (audio) {
        const clipOffset = (this.playhead - clip.timeline_in) * clip.speed;
        const sourceTime = clip.source_in + clipOffset;
        const curVol = this.getClipVolumeAtTime(clip, this.playhead);
        const targetVol = Math.max(0, Math.min(1, curVol * track.volume * this.masterVolume));
        audio.volume = targetVol;
        audio.playbackRate = clip.speed;

        if (!this.isPlaying) {
          if (!isScrubbing && Math.abs(audio.currentTime - sourceTime) > 0.04) {
            audio.currentTime = sourceTime;
          }
          if (!audio.paused) audio.pause();
        } else {
          // While playing, ONLY resync on drift > 0.35s to prevent audio clicks/stutters
          if (Math.abs(audio.currentTime - sourceTime) > 0.35) {
            audio.currentTime = sourceTime;
          }
          if (audio.paused) {
            audio.play().catch(() => {});
          }
        }
      }
    }

    // Pause all inactive clip audio elements
    for (const [id, audio] of this.clipAudioElements) {
      if (!activeAudioClipIds.has(id)) {
        if (!audio.paused) audio.pause();
      }
    }
  }

  interpolateProperty(keyframes: Keyframe[] | undefined, property: string, baseValue: number, time: number): number {
    if (!keyframes || keyframes.length === 0) return baseValue;
    const propKfs = keyframes
      .filter((k) => k.property === property)
      .sort((a, b) => a.time - b.time);

    if (propKfs.length === 0) return baseValue;

    if (time <= propKfs[0].time) {
      return propKfs[0].value;
    }
    if (time >= propKfs[propKfs.length - 1].time) {
      return propKfs[propKfs.length - 1].value;
    }

    for (let i = 0; i < propKfs.length - 1; i++) {
      const k1 = propKfs[i];
      const k2 = propKfs[i + 1];
      if (time >= k1.time && time <= k2.time) {
        const span = k2.time - k1.time;
        const t = span > 0 ? Math.max(0, Math.min(1, (time - k1.time) / span)) : 0;
        return k1.value + (k2.value - k1.value) * t;
      }
    }

    return propKfs[propKfs.length - 1].value;
  }

  getClipTransformAtTime(clip: Clip, time: number): { scale: number; rotation: number; anchorX: number; anchorY: number } {
    // 1. Linear keyframe interpolation PER PROPERTY independently
    const kfs = clip.keyframes;
    let scale = this.interpolateProperty(kfs, "scale", clip.scale ?? 1.0, time);
    let rotation = this.interpolateProperty(kfs, "rotation", clip.rotation ?? 0.0, time);
    let anchorX = this.interpolateProperty(kfs, "anchor_x", clip.anchor_x ?? 0.5, time);
    let anchorY = this.interpolateProperty(kfs, "anchor_y", clip.anchor_y ?? 0.5, time);

    // 2. High priority transient transform override during live slider/scrub dragging
    const transient = this.activeTransientTransform.get(clip.id);
    if (transient) {
      if (transient.scale !== undefined) scale = transient.scale;
      if (transient.rotation !== undefined) rotation = transient.rotation;
      if (transient.anchorX !== undefined) anchorX = transient.anchorX;
      if (transient.anchorY !== undefined) anchorY = transient.anchorY;
    }

    return { scale, rotation, anchorX, anchorY };
  }

  getClipVolumeAtTime(clip: Clip, time: number): number {
    const baseVol = clip.volume ?? 1.0;
    return this.interpolateProperty(clip.keyframes, "volume", baseVol, time);
  }

  drawTransformed(
    media: CanvasImageSource,
    mediaWidth: number,
    mediaHeight: number,
    transform: { scale: number; rotation: number; anchorX: number; anchorY: number }
  ) {
    const canvasWidth = this.previewCanvas.width;
    const canvasHeight = this.previewCanvas.height;

    // Strict Sequence Resolution Boundary Clipping:
    // Transformed/rotated footage MUST NEVER bleed outside project resolution frame!
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.rect(0, 0, canvasWidth, canvasHeight);
    this.ctx.clip();

    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = "high";

    const safeMediaWidth = mediaWidth > 0 ? mediaWidth : canvasWidth;
    const safeMediaHeight = mediaHeight > 0 ? mediaHeight : canvasHeight;
    const mediaAspect = safeMediaWidth / safeMediaHeight;
    const canvasAspect = canvasWidth / canvasHeight;

    let baseW = canvasWidth;
    let baseH = canvasHeight;
    let baseX = 0;
    let baseY = 0;

    if (mediaAspect > canvasAspect) {
      baseH = canvasWidth / mediaAspect;
      baseY = (canvasHeight - baseH) / 2;
    } else {
      baseW = canvasHeight * mediaAspect;
      baseX = (canvasWidth - baseW) / 2;
    }

    const { scale, rotation, anchorX, anchorY } = transform;
    const pivotX = baseX + baseW * anchorX;
    const pivotY = baseY + baseH * anchorY;

    this.ctx.translate(pivotX, pivotY);
    if (rotation !== 0) {
      this.ctx.rotate((rotation * Math.PI) / 180);
    }
    if (scale !== 1.0) {
      this.ctx.scale(scale, scale);
    }
    this.ctx.drawImage(media, -baseW * anchorX, -baseH * anchorY, baseW, baseH);
    this.ctx.restore();
  }

  drawLetterboxed(media: CanvasImageSource, mediaWidth: number, mediaHeight: number) {
    this.drawTransformed(media, mediaWidth, mediaHeight, { scale: 1.0, rotation: 0, anchorX: 0.5, anchorY: 0.5 });
  }

  formatTimecode(seconds: number): string {
    const totalFrames = Math.floor(seconds * (this.project?.fps || 30.0));
    const fps = Math.floor(this.project?.fps || 30.0);

    const f = totalFrames % fps;
    const s = Math.floor(seconds) % 60;
    const m = Math.floor(seconds / 60) % 60;
    const h = Math.floor(seconds / 3600);

    const pad = (n: number) => n.toString().padStart(2, "0");
    return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
  }

  async newProject() {
    const confirm = await this.showConfirm(
      "Create New Project?",
      "Are you sure you want to create a new project? Any unsaved changes in your current project will be discarded.",
      "New Project",
      false,
      "info"
    );
    if (!confirm) return;
    try {
      this.project = await invoke<Project>("new_project");
      await this.fetchProject();
      this.seek(0);
    } catch (err) {
      console.error("Failed to create new project:", err);
    }
  }

  async saveProjectAs() {
    try {
      const savedPath = await invoke<string>("save_project_dialog");
      await this.fetchProject();
      await this.showAlert("Project Saved", `Project successfully saved to:\n${savedPath}`, "success");
    } catch (err) {
      if (err !== "Save cancelled") {
        await this.showAlert("Save Failed", `Save failed: ${err}`, "error");
      }
    }
  }

  async saveProject() {
    try {
      const savedPath = await invoke<string>("save_project");
      await this.fetchProject();
      await this.showAlert("Project Saved", `Project successfully saved to:\n${savedPath}`, "success");
    } catch (err) {
      if (err !== "Save cancelled") {
        await this.showAlert("Save Failed", `Save failed: ${err}`, "error");
      }
    }
  }

  async openProject() {
    try {
      await invoke("open_project_dialog");
      await this.fetchProject();
    } catch (err) {
      if (err !== "Open cancelled") {
        await this.showAlert("Open Failed", `Open failed: ${err}`, "error");
      }
    }
  }

  async exportVideo() {
    try {
      const info = await invoke<ExportInfo>("get_export_info");
      if (info.video_clip_count === 0 && info.audio_clip_count === 0) {
        await this.showAlert(
          "Timeline Empty",
          "There are no active or enabled clips on the timeline to render.\n\nPlease add or enable media clips before exporting.",
          "warning"
        );
        return;
      }
      this.showRenderModal(info);
    } catch (err) {
      await this.showAlert("Export Failed", `Unable to initialize export:\n${err}`, "error");
    }
  }

  async showRenderModal(info: ExportInfo) {
    const existing = document.getElementById("render-modal-overlay");
    if (existing) existing.remove();

    let outputPath = info.default_output_path;
    let isRendering = false;
    let unlistenProgress: UnlistenFn | null = null;
    let logs: string[] = [];
    let isLogOpen = false;

    const formatDuration = (sec: number) => {
      if (isNaN(sec) || sec < 0) sec = 0;
      const s = Math.floor(sec) % 60;
      const m = Math.floor(sec / 60) % 60;
      const h = Math.floor(sec / 3600);
      const pad = (n: number) => n.toString().padStart(2, "0");
      return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
    };

    const formatBytes = (bytes: number) => {
      if (!bytes || bytes < 0) return "0 B";
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    };

    const overlay = document.createElement("div");
    overlay.className = "render-modal-overlay";
    overlay.id = "render-modal-overlay";

    overlay.innerHTML = `
      <div class="render-modal-box">
        <div class="render-modal-header">
          <div class="render-modal-title">
            <i class="bi bi-film"></i>
            <span id="render-modal-title-text">Export Video</span>
            <span id="render-live-indicator" style="display: none;" class="render-live-badge">
              <span class="pulse-dot"></span> RENDERING
            </span>
          </div>
          <button class="render-modal-close-btn" id="render-modal-close-btn" title="Close">
            <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
              <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
              <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
            </svg>
          </button>
        </div>

        <div class="render-modal-body" id="render-modal-body">
          <div class="render-specs-grid">
            <div class="render-spec-card">
              <span class="render-spec-label">Timeline Duration</span>
              <span class="render-spec-value">${formatDuration(info.total_duration)} (${info.total_duration.toFixed(1)}s)</span>
            </div>
            <div class="render-spec-card">
              <span class="render-spec-label">Resolution</span>
              <span class="render-spec-value">${info.width} &times; ${info.height}</span>
            </div>
            <div class="render-spec-card">
              <span class="render-spec-label">Framerate</span>
              <span class="render-spec-value">${info.fps} FPS</span>
            </div>
            <div class="render-spec-card">
              <span class="render-spec-label">Video Codec</span>
              <span class="render-spec-value">H.264 / MP4 (Fast)</span>
            </div>
            <div class="render-spec-card">
              <span class="render-spec-label">Audio Stream</span>
              <span class="render-spec-value">AAC 192 kbps Stereo</span>
            </div>
            <div class="render-spec-card">
              <span class="render-spec-label">Active Clips</span>
              <span class="render-spec-value">${info.video_clip_count} video, ${info.audio_clip_count} audio</span>
            </div>
          </div>

          ${
            this.markIn !== null && this.markOut !== null && this.markOut > this.markIn
              ? `
              <div class="render-destination-box" style="margin-bottom: 12px; background: rgba(14, 165, 233, 0.08); border-color: rgba(14, 165, 233, 0.35);">
                <div class="render-destination-header">
                  <span style="color: #38bdf8;"><i class="bi bi-clock-history"></i> Render Work Area</span>
                  <span style="font-size: 10px; color: #38bdf8; font-weight: 600;">In/Out Range Active</span>
                </div>
                <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">
                  <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 12px; color: var(--text-main);">
                    <input type="radio" name="export-range-opt" value="inout" checked id="export-range-inout" />
                    <span><strong>In to Out Range:</strong> ${this.formatTimecode(this.markIn)} &ndash; ${this.formatTimecode(this.markOut)} (${(this.markOut - this.markIn).toFixed(1)}s)</span>
                  </label>
                  <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 12px; color: var(--text-muted);">
                    <input type="radio" name="export-range-opt" value="entire" id="export-range-entire" />
                    <span><strong>Entire Sequence:</strong> 00:00:00:00 &ndash; ${this.formatTimecode(info.total_duration)} (${info.total_duration.toFixed(1)}s)</span>
                  </label>
                </div>
              </div>`
              : ""
          }

          <div class="render-destination-box">
            <div class="render-destination-header">
              <span><i class="bi bi-folder2-open"></i> Export Destination File</span>
              <span style="font-size: 10px; color: var(--text-faint);">Format: MP4 Container</span>
            </div>
            <div class="render-destination-input-group">
              <input type="text" class="render-destination-input" id="render-dest-path-input" value="${outputPath}" spellcheck="false" />
              <button class="btn-render-browse" id="render-browse-btn">
                <i class="bi bi-folder2"></i> Browse...
              </button>
            </div>
            <div id="render-file-exists-warning" class="render-file-exists-warning" style="display: none;">
              <i class="bi bi-exclamation-triangle-fill"></i>
              <span>Warning: A file with this name already exists and will be overwritten!</span>
            </div>
          </div>
        </div>

        <div class="render-modal-footer" id="render-modal-footer">
          <button class="btn-modal-cancel" id="render-action-cancel-btn">Cancel</button>
          <button class="btn-modal-confirm" id="render-action-start-btn">
            <i class="bi bi-camera-reels"></i> Start Rendering
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const updateFileExistsWarning = async (pathToCheck: string) => {
      const warningEl = document.getElementById("render-file-exists-warning");
      if (!warningEl) return;
      let target = pathToCheck.trim();
      if (!target) {
        warningEl.style.display = "none";
        return;
      }
      if (!target.toLowerCase().endsWith(".mp4")) {
        target += ".mp4";
      }
      try {
        const exists = await invoke<boolean>("check_file_exists", { path: target });
        warningEl.style.display = exists ? "flex" : "none";
      } catch (_) {
        warningEl.style.display = "none";
      }
    };

    updateFileExistsWarning(outputPath);

    const destInput = overlay.querySelector("#render-dest-path-input") as HTMLInputElement;
    destInput?.addEventListener("input", () => {
      updateFileExistsWarning(destInput.value);
    });
    destInput?.addEventListener("change", () => {
      updateFileExistsWarning(destInput.value);
    });

    const closeModal = async () => {
      if (isRendering) {
        const confirmCancel = await this.showConfirm(
          "Cancel Active Render?",
          "A video export is currently in progress. Closing this window will cancel the render.\n\nAre you sure you want to cancel?",
          "Cancel Render",
          true,
          "error"
        );
        if (!confirmCancel) return;
        try {
          await invoke("cancel_export");
        } catch (_) {}
      }

      if (unlistenProgress) {
        unlistenProgress();
        unlistenProgress = null;
      }
      overlay.remove();
    };

    // Close buttons
    overlay.querySelector("#render-modal-close-btn")?.addEventListener("click", closeModal);
    overlay.querySelector("#render-action-cancel-btn")?.addEventListener("click", closeModal);

    // Browse Destination button
    overlay.querySelector("#render-browse-btn")?.addEventListener("click", async () => {
      const fileName = outputPath.split(/[/\\]/).pop() || "render.mp4";
      const picked = await invoke<string | null>("pick_export_path", { defaultFilename: fileName });
      if (picked) {
        outputPath = picked;
        const input = document.getElementById("render-dest-path-input") as HTMLInputElement;
        if (input) input.value = outputPath;
        updateFileExistsWarning(outputPath);
      }
    });

    // Start Rendering button
    const startBtn = overlay.querySelector("#render-action-start-btn") as HTMLButtonElement;
    startBtn?.addEventListener("click", async () => {
      const input = document.getElementById("render-dest-path-input") as HTMLInputElement;
      if (input && input.value.trim()) {
        outputPath = input.value.trim();
      }

      if (!outputPath.toLowerCase().endsWith(".mp4")) {
        outputPath += ".mp4";
      }

      // Check if destination file already exists and prompt user
      try {
        const exists = await invoke<boolean>("check_file_exists", { path: outputPath });
        if (exists) {
          const fileName = outputPath.split(/[/\\]/).pop() || "render.mp4";
          const confirmOverwrite = await this.showConfirm(
            "File Already Exists",
            `A file named "${fileName}" already exists at:\n\n${outputPath}\n\nDo you want to overwrite it?`,
            "Overwrite File",
            true,
            "warning"
          );
          if (!confirmOverwrite) {
            return;
          }
        }
      } catch (err) {
        console.warn("Could not check file existence:", err);
      }

      let rangeIn: number | null = null;
      let rangeOut: number | null = null;
      const rangeOpt = overlay.querySelector('input[name="export-range-opt"]:checked') as HTMLInputElement | null;
      if (rangeOpt && rangeOpt.value === "inout" && this.markIn !== null && this.markOut !== null) {
        rangeIn = this.markIn;
        rangeOut = this.markOut;
      }
      const targetDuration = rangeIn !== null && rangeOut !== null ? (rangeOut - rangeIn) : info.total_duration;

      isRendering = true;

      // Switch header UI
      const titleText = document.getElementById("render-modal-title-text");
      if (titleText) titleText.textContent = "Rendering Video";
      const liveBadge = document.getElementById("render-live-indicator");
      if (liveBadge) liveBadge.style.display = "inline-flex";

      // Switch body to Active Rendering Screen
      const body = document.getElementById("render-modal-body");
      if (body) {
        body.innerHTML = `
          <div class="render-hero-progress-container">
            <div class="render-hero-percentage" id="render-val-percent">0.0%</div>
            <div class="render-hero-phase" id="render-val-phase">
              <i class="bi bi-hourglass-split"></i> Initializing encoder...
            </div>
            <div class="render-progress-bar-track">
              <div class="render-progress-bar-fill" id="render-progress-fill" style="width: 0%;"></div>
            </div>
          </div>

          <div class="render-stats-matrix">
            <div class="render-stat-card">
              <span class="render-stat-title">Render Time (Elapsed)</span>
              <span class="render-stat-val accent" id="render-val-elapsed">00:00:00</span>
            </div>
            <div class="render-stat-card">
              <span class="render-stat-title">Time Remaining (ETA)</span>
              <span class="render-stat-val cyan" id="render-val-eta">Calculating...</span>
            </div>
            <div class="render-stat-card">
              <span class="render-stat-title">Timeline Position</span>
              <span class="render-stat-val" id="render-val-position">00:00 / ${formatDuration(targetDuration)}</span>
            </div>
            <div class="render-stat-card">
              <span class="render-stat-title">Encoding Speed</span>
              <span class="render-stat-val green" id="render-val-speed">0.0x</span>
            </div>
            <div class="render-stat-card">
              <span class="render-stat-title">Current Frame & FPS</span>
              <span class="render-stat-val" id="render-val-fps">0 (0.0 fps)</span>
            </div>
            <div class="render-stat-card">
              <span class="render-stat-title">Output Size / Bitrate</span>
              <span class="render-stat-val" id="render-val-size">0 KB</span>
            </div>
          </div>

          <div class="render-log-expander">
            <div class="render-log-expander-header" id="render-log-toggle">
              <span><i class="bi bi-terminal"></i> Console Log (<span id="render-log-count">0</span> lines)</span>
              <i class="bi bi-chevron-down" id="render-log-arrow"></i>
            </div>
            <div class="render-log-console" id="render-log-console" style="display: none;"></div>
          </div>
        `;
      }

      // Switch footer to Cancel Button
      const footer = document.getElementById("render-modal-footer");
      if (footer) {
        footer.innerHTML = `
          <button class="btn-modal-cancel" id="render-active-cancel-btn" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.4);">
            <i class="bi bi-stop-circle"></i> Cancel Render
          </button>
        `;
        document.getElementById("render-active-cancel-btn")?.addEventListener("click", async () => {
          try {
            await invoke("cancel_export");
          } catch (err) {
            console.error("Cancel export failed:", err);
          }
        });
      }

      // Wire terminal log toggle
      document.getElementById("render-log-toggle")?.addEventListener("click", () => {
        isLogOpen = !isLogOpen;
        const consoleEl = document.getElementById("render-log-console");
        const arrowEl = document.getElementById("render-log-arrow");
        if (consoleEl) consoleEl.style.display = isLogOpen ? "block" : "none";
        if (arrowEl) arrowEl.className = isLogOpen ? "bi bi-chevron-up" : "bi bi-chevron-down";
      });

      // Listen for real-time progress events from Rust
      unlistenProgress = await listen<RenderProgress>("render-progress", (event) => {
        const prog = event.payload;

        const percentEl = document.getElementById("render-val-percent");
        const fillEl = document.getElementById("render-progress-fill");
        const phaseEl = document.getElementById("render-val-phase");
        const elapsedEl = document.getElementById("render-val-elapsed");
        const etaEl = document.getElementById("render-val-eta");
        const posEl = document.getElementById("render-val-position");
        const speedEl = document.getElementById("render-val-speed");
        const fpsEl = document.getElementById("render-val-fps");
        const sizeEl = document.getElementById("render-val-size");

        if (percentEl) percentEl.textContent = `${prog.percentage.toFixed(1)}%`;
        if (fillEl) fillEl.style.width = `${prog.percentage.toFixed(1)}%`;
        if (elapsedEl) elapsedEl.textContent = formatDuration(prog.elapsed_sec);

        if (etaEl) {
          if (prog.phase === "finalizing") {
            etaEl.textContent = "Finalizing...";
          } else if (prog.eta_sec > 0) {
            etaEl.textContent = formatDuration(prog.eta_sec);
          } else {
            etaEl.textContent = "Calculating...";
          }
        }

        if (posEl) posEl.textContent = `${formatDuration(prog.current_time_sec)} / ${formatDuration(prog.total_duration_sec)}`;
        if (speedEl) speedEl.textContent = prog.speed || "0x";
        if (fpsEl) fpsEl.textContent = `Frame ${prog.frame} (${prog.fps.toFixed(1)} fps)`;
        if (sizeEl) {
          const bitrateStr = prog.bitrate_kbps > 0 ? ` @ ${Math.round(prog.bitrate_kbps)} kbps` : "";
          sizeEl.textContent = `${formatBytes(prog.total_size_bytes)}${bitrateStr}`;
        }

        if (phaseEl) {
          if (prog.phase === "preparing") {
            phaseEl.innerHTML = `<i class="bi bi-hourglass-split"></i> Preparing timeline video & audio mix...`;
          } else if (prog.phase === "rendering") {
            phaseEl.innerHTML = `<i class="bi bi-gear-wide-connected"></i> Encoding frames... (${prog.speed})`;
          } else if (prog.phase === "finalizing") {
            phaseEl.innerHTML = `<i class="bi bi-check2-circle"></i> Finalizing MP4 container...`;
          }
        }

        // Collect logs
        if (prog.log_line) {
          logs.push(prog.log_line);
          const countEl = document.getElementById("render-log-count");
          if (countEl) countEl.textContent = logs.length.toString();
          const consoleEl = document.getElementById("render-log-console");
          if (consoleEl) {
            consoleEl.textContent = logs.slice(-100).join("\n");
            consoleEl.scrollTop = consoleEl.scrollHeight;
          }
        }

        // Completion Handling
        if (prog.phase === "complete") {
          isRendering = false;
          if (liveBadge) liveBadge.style.display = "none";
          if (titleText) titleText.textContent = "Export Finished";

          if (body) {
            body.innerHTML = `
              <div class="render-success-container">
                <div class="render-success-icon">
                  <i class="bi bi-check-lg"></i>
                </div>
                <div class="render-success-title">Video Rendered Successfully!</div>
                <div class="render-success-subtitle">
                  Output file saved to:<br />
                  <strong style="color: var(--text-main); font-family: var(--font-mono);">${prog.output_path}</strong>
                </div>

                <div class="render-specs-grid" style="width: 100%; margin-top: 8px;">
                  <div class="render-spec-card">
                    <span class="render-spec-label">Total Render Time</span>
                    <span class="render-spec-value accent">${formatDuration(prog.elapsed_sec)}</span>
                  </div>
                  <div class="render-spec-card">
                    <span class="render-spec-label">Final File Size</span>
                    <span class="render-spec-value green">${formatBytes(prog.total_size_bytes)}</span>
                  </div>
                  <div class="render-spec-card">
                    <span class="render-spec-label">Average Speed</span>
                    <span class="render-spec-value cyan">${(info.total_duration / Math.max(0.1, prog.elapsed_sec)).toFixed(1)}x real-time</span>
                  </div>
                </div>
              </div>
            `;
          }

          if (footer) {
            footer.innerHTML = `
              <button class="btn-modal-cancel" id="render-open-folder-btn">
                <i class="bi bi-folder2-open"></i> Open in Folder
              </button>
              <button class="btn-modal-confirm" id="render-done-btn">
                <i class="bi bi-check-lg"></i> Done
              </button>
            `;
            document.getElementById("render-open-folder-btn")?.addEventListener("click", () => {
              invoke("reveal_in_explorer", { path: prog.output_path }).catch(console.error);
            });
            document.getElementById("render-done-btn")?.addEventListener("click", () => {
              closeModal();
            });
          }
        } else if (prog.phase === "cancelled") {
          isRendering = false;
          if (liveBadge) liveBadge.style.display = "none";
          if (titleText) titleText.textContent = "Export Cancelled";

          if (body) {
            body.innerHTML = `
              <div class="render-success-container">
                <div class="render-success-icon" style="background: rgba(245, 158, 11, 0.15); border-color: rgba(245, 158, 11, 0.4); color: #f59e0b; box-shadow: 0 0 25px rgba(245, 158, 11, 0.2);">
                  <i class="bi bi-slash-circle"></i>
                </div>
                <div class="render-success-title">Rendering Cancelled</div>
                <div class="render-success-subtitle">The video export process was cancelled by user request.</div>
              </div>
            `;
          }

          if (footer) {
            footer.innerHTML = `<button class="btn-modal-confirm" id="render-close-cancelled-btn">Close</button>`;
            document.getElementById("render-close-cancelled-btn")?.addEventListener("click", closeModal);
          }
        } else if (prog.phase === "error") {
          isRendering = false;
          if (liveBadge) liveBadge.style.display = "none";
          if (titleText) titleText.textContent = "Export Failed";

          if (body) {
            body.innerHTML = `
              <div class="render-success-container">
                <div class="render-success-icon" style="background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.4); color: #ef4444; box-shadow: 0 0 25px rgba(239, 68, 68, 0.2);">
                  <i class="bi bi-exclamation-triangle"></i>
                </div>
                <div class="render-success-title">Export Failed</div>
                <div class="render-success-subtitle" style="color: #fca5a5;">
                  ${prog.error || "An unknown FFmpeg encoding error occurred."}
                </div>
              </div>
            `;
          }

          if (footer) {
            footer.innerHTML = `<button class="btn-modal-confirm danger" id="render-close-error-btn">Close</button>`;
            document.getElementById("render-close-error-btn")?.addEventListener("click", closeModal);
          }
        }
      });

      // Launch the background export via IPC
      try {
        await invoke("start_export", { outputPath, rangeIn, rangeOut });
      } catch (err) {
        isRendering = false;
        await this.showAlert("Export Failed", `Failed to start video rendering:\n${err}`, "error");
        closeModal();
      }
    });
  }

  async showSystemInfoModal() {
    const existing = document.getElementById("sysinfo-modal-overlay");
    if (existing) existing.remove();

    let sysInfo: SystemInfo | null = this.cachedSysInfo;
    if (!sysInfo) {
      try {
        sysInfo = await invoke<SystemInfo>("get_system_info");
        this.cachedSysInfo = sysInfo;
      } catch (err) {
        console.error("Failed to load system info:", err);
      }
    } else {
      // Refresh memory in background asynchronously without blocking UI
      invoke<SystemInfo>("get_system_info").then((fresh) => {
        this.cachedSysInfo = fresh;
      }).catch(() => {});
    }

    // Query active WebGL renderer
    let webglRenderer = "Hardware Acceleration Active";
    let webglVendor = "Default GPU";
    try {
      const canvas = document.createElement("canvas");
      const gl = (canvas.getContext("webgl2") || canvas.getContext("webgl") || canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
      if (gl) {
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        if (dbg) {
          webglRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || webglRenderer;
          webglVendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || webglVendor;
        }
      }
    } catch (_) {}

    const totalRamGb = sysInfo && sysInfo.total_ram_mb > 0 ? (sysInfo.total_ram_mb / 1024).toFixed(1) : "Unknown";
    const freeRamGb = sysInfo && sysInfo.free_ram_mb > 0 ? (sysInfo.free_ram_mb / 1024).toFixed(1) : "Unknown";

    const overlay = document.createElement("div");
    overlay.className = "app-modal-overlay";
    overlay.id = "sysinfo-modal-overlay";

    overlay.innerHTML = `
      <div class="sysinfo-modal-box">
        <div class="render-modal-header">
          <div class="render-modal-title">
            <i class="bi bi-cpu-fill"></i>
            <span>System Information & Hardware Acceleration</span>
          </div>
          <button class="render-modal-close-btn" id="sysinfo-close-btn" title="Close">
            <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
              <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
              <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
            </svg>
          </button>
        </div>

        <div class="sysinfo-body">
          <!-- Software & Engine -->
          <div class="sysinfo-card">
            <div class="sysinfo-card-header">
              <i class="bi bi-terminal-fill"></i> Software & Core Engines
            </div>
            <div class="sysinfo-grid">
              <div class="sysinfo-item">
                <span class="sysinfo-label">Application</span>
                <span class="sysinfo-value">${sysInfo?.app_name || "Axion Studio"} (v${sysInfo?.app_version || "0.1.0"})</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Runtime Engine</span>
                <span class="sysinfo-value">Tauri v2 (Native Rust 2024 Core)</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Video Encoder Engine</span>
                <span class="sysinfo-value">FFmpeg (Baked-in Zero-Dependency Binary)</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">FFmpeg Build</span>
                <span class="sysinfo-value">${sysInfo?.ffmpeg_version || "FFmpeg 9.0"}</span>
              </div>
            </div>
          </div>

          <!-- Operating System -->
          <div class="sysinfo-card">
            <div class="sysinfo-card-header">
              <i class="bi bi-windows"></i> Operating System
            </div>
            <div class="sysinfo-grid">
              <div class="sysinfo-item">
                <span class="sysinfo-label">OS Platform</span>
                <span class="sysinfo-value">${sysInfo?.os_version || sysInfo?.os_name || "Windows 64-bit"}</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Architecture</span>
                <span class="sysinfo-value">${sysInfo?.architecture || "x86_64"} (64-bit Native)</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Computer Host</span>
                <span class="sysinfo-value">${sysInfo?.computer_name || "localhost"}</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Webview Runtime</span>
                <span class="sysinfo-value">Microsoft Edge WebView2 (Chromium)</span>
              </div>
            </div>
          </div>

          <!-- Hardware & Memory -->
          <div class="sysinfo-card">
            <div class="sysinfo-card-header">
              <i class="bi bi-memory"></i> Hardware Specifications
            </div>
            <div class="sysinfo-grid">
              <div class="sysinfo-item" style="grid-column: 1 / -1;">
                <span class="sysinfo-label">Processor (CPU)</span>
                <span class="sysinfo-value" style="color: var(--accent);">${sysInfo?.cpu_model || "Unknown Processor"} (${sysInfo?.cpu_threads || 1} Logical Cores)</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Total Installed Memory</span>
                <span class="sysinfo-value">${totalRamGb} GB RAM</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Available System Memory</span>
                <span class="sysinfo-value" style="color: #4ade80;">${freeRamGb} GB Available</span>
              </div>
            </div>
          </div>

          <!-- GPU & Acceleration -->
          <div class="sysinfo-card">
            <div class="sysinfo-card-header">
              <i class="bi bi-gpu-card"></i> GPU & Hardware Acceleration
            </div>
            <div class="sysinfo-grid">
              <div class="sysinfo-item" style="grid-column: 1 / -1;">
                <span class="sysinfo-label">Active WebGL Display Adapter</span>
                <span class="sysinfo-value" style="color: #38bdf8;">${webglRenderer}</span>
              </div>
              ${
                sysInfo?.gpus && sysInfo.gpus.length > 0
                  ? `
                <div class="sysinfo-item" style="grid-column: 1 / -1;">
                  <span class="sysinfo-label">Detected Physical Graphics Adapters</span>
                  <div class="sysinfo-badge-list">
                    ${sysInfo.gpus.map((gpu) => `<span class="sysinfo-badge green"><i class="bi bi-display"></i> ${gpu}</span>`).join("")}
                  </div>
                </div>
              `
                  : ""
              }
              <div class="sysinfo-item" style="grid-column: 1 / -1;">
                <span class="sysinfo-label">Supported Hardware Video Acceleration Methods</span>
                <div class="sysinfo-badge-list">
                  ${
                    sysInfo?.ffmpeg_hwaccels && sysInfo.ffmpeg_hwaccels.length > 0
                      ? sysInfo.ffmpeg_hwaccels
                          .map((acc) => `<span class="sysinfo-badge accent"><i class="bi bi-lightning-charge-fill"></i> ${acc.toUpperCase()}</span>`)
                          .join("")
                      : `<span class="sysinfo-badge">CPU Fast (libx264)</span>`
                  }
                </div>
              </div>
            </div>
          </div>

          <!-- Project & Sequence Information -->
          <div class="sysinfo-card">
            <div class="sysinfo-card-header">
              <i class="bi bi-film"></i> Project & Sequence State
            </div>
            <div class="sysinfo-grid">
              <div class="sysinfo-item">
                <span class="sysinfo-label">Active Project</span>
                <span class="sysinfo-value">${this.project?.name || "Untitled Project"}</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Project Resolution</span>
                <span class="sysinfo-value">${this.project?.width || 1920} &times; ${this.project?.height || 1080} @ ${this.project?.fps || 30} FPS</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Media Library Pool</span>
                <span class="sysinfo-value">${this.project ? Object.keys(this.project.media_pool).length : 0} Assets Loaded</span>
              </div>
              <div class="sysinfo-item">
                <span class="sysinfo-label">Playhead Position</span>
                <span class="sysinfo-value">${this.formatTimecode(this.playhead)}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="render-modal-footer">
          <button class="btn-modal-cancel" id="sysinfo-copy-btn">
            <i class="bi bi-clipboard"></i> Copy Specs
          </button>
          <button class="btn-modal-confirm" id="sysinfo-ok-btn">OK</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector("#sysinfo-close-btn")?.addEventListener("click", close);
    overlay.querySelector("#sysinfo-ok-btn")?.addEventListener("click", close);

    overlay.querySelector("#sysinfo-copy-btn")?.addEventListener("click", async () => {
      const specsText = [
        `### System Specifications`,
        `- **App**: ${sysInfo?.app_name || "Axion Studio"} v${sysInfo?.app_version || "0.1.0"}`,
        `- **OS**: ${sysInfo?.os_version || sysInfo?.os_name || "Windows"} (${sysInfo?.architecture})`,
        `- **CPU**: ${sysInfo?.cpu_model} (${sysInfo?.cpu_threads} cores)`,
        `- **RAM**: ${totalRamGb} GB Total (${freeRamGb} GB Available)`,
        `- **WebGL Renderer**: ${webglRenderer}`,
        `- **GPUs**: ${sysInfo?.gpus.join(", ") || "N/A"}`,
        `- **HW Acceleration**: ${sysInfo?.ffmpeg_hwaccels.join(", ") || "CPU"}`,
        `- **Project**: ${this.project?.name} (${this.project?.width}x${this.project?.height} @ ${this.project?.fps}fps)`,
      ].join("\n");

      try {
        await navigator.clipboard.writeText(specsText);
        const copyBtn = document.getElementById("sysinfo-copy-btn");
        if (copyBtn) {
          copyBtn.innerHTML = `<i class="bi bi-check-lg" style="color: #4ade80;"></i> Copied!`;
          setTimeout(() => {
            if (copyBtn) copyBtn.innerHTML = `<i class="bi bi-clipboard"></i> Copy Specs`;
          }, 2000);
        }
      } catch (e) {
        console.error("Clipboard copy failed:", e);
      }
    });
  }

  // ==========================================================================
  // Settings, Appearance & Design System Engine
  // ==========================================================================
  getDefaultAccentForStyle(styleName: string): string {
    switch (styleName) {
      case "winui":
        return "#007acc";
      case "macos":
        return "#0091ff";
      case "libadwaita":
        return "#3584e4";
      case "legacy":
      default:
        return "#e06c28";
    }
  }

  loadUiStyle() {
    const saved = localStorage.getItem("axion-ui-style") || "winui";
    document.documentElement.setAttribute("data-ui-style", saved);
    const effect = saved === "winui" ? "winui" : (saved === "macos" ? "macos" : null);
    invoke("set_window_effects", { effect }).catch(() => {});
  }

  setUiStyle(styleName: string) {
    document.documentElement.setAttribute("data-ui-style", styleName);
    localStorage.setItem("axion-ui-style", styleName);
    const effect = styleName === "winui" ? "winui" : (styleName === "macos" ? "macos" : null);
    invoke("set_window_effects", { effect }).catch(() => {});
    const cards = document.querySelectorAll(".style-card");
    cards.forEach((card) => {
      const isTarget = card.getAttribute("data-style-id") === styleName;
      card.classList.toggle("active", isTarget);
    });

    const newAccent = this.getDefaultAccentForStyle(styleName);
    // Update dynamic default card if Settings modal is open
    const defaultCardColor = document.querySelector(`.theme-card[data-theme-id="default"] .theme-swatch`) as HTMLElement | null;
    const defaultCardDesc = document.querySelector(`.theme-card[data-theme-id="default"] .theme-card-desc`) as HTMLElement | null;
    if (defaultCardColor) {
      defaultCardColor.style.background = newAccent;
    }
    if (defaultCardDesc) {
      defaultCardDesc.textContent = `Native accent for chosen UI style (${newAccent})`;
    }

    const currentTheme = localStorage.getItem("axion-theme") || "default";
    if (currentTheme === "default") {
      document.documentElement.style.removeProperty("--accent");
      document.documentElement.style.removeProperty("--accent-hover");
      document.documentElement.style.removeProperty("--accent-active");
      document.documentElement.style.removeProperty("--accent-dim");
      const previewBox = document.querySelector<HTMLElement>("#custom-accent-preview-box");
      if (previewBox) {
        previewBox.style.background = newAccent;
      }
      const picker = document.querySelector<HTMLInputElement>("#custom-accent-picker");
      const hexInput = document.querySelector<HTMLInputElement>("#custom-accent-hex-input");
      if (picker) picker.value = newAccent;
      if (hexInput) hexInput.value = newAccent;
    }

    requestAnimationFrame(() => {
      const rw = this.rulerCanvas ? (parseFloat(this.rulerCanvas.style.width) || this.rulerCanvas.width || 800) : 800;
      this.renderRuler(rw);
    });
  }

  loadWindowControls() {
    const saved = localStorage.getItem("axion-window-controls") || "auto";
    document.documentElement.setAttribute("data-window-controls", saved);
  }

  setWindowControls(mode: string) {
    document.documentElement.setAttribute("data-window-controls", mode);
    localStorage.setItem("axion-window-controls", mode);
    const cards = document.querySelectorAll(".window-ctrl-card");
    cards.forEach((card) => {
      const isTarget = card.getAttribute("data-ctrl-id") === mode;
      card.classList.toggle("active", isTarget);
    });
  }

  loadTheme() {
    let savedTheme = localStorage.getItem("axion-theme") || "default";
    if (savedTheme === "amber" && !localStorage.getItem("axion-theme-explicit")) {
      savedTheme = "default";
      localStorage.setItem("axion-theme", "default");
    }
    const customAccent = localStorage.getItem("axion-custom-accent");

    if (savedTheme === "custom" && customAccent) {
      this.applyCustomAccent(customAccent, false);
    } else {
      document.documentElement.setAttribute("data-theme", savedTheme);
      document.documentElement.style.removeProperty("--accent");
      document.documentElement.style.removeProperty("--accent-hover");
      document.documentElement.style.removeProperty("--accent-active");
      document.documentElement.style.removeProperty("--accent-dim");
    }
  }

  setTheme(themeName: string) {
    document.documentElement.setAttribute("data-theme", themeName);
    localStorage.setItem("axion-theme", themeName);
    localStorage.setItem("axion-theme-explicit", "true");
    document.documentElement.style.removeProperty("--accent");
    document.documentElement.style.removeProperty("--accent-hover");
    document.documentElement.style.removeProperty("--accent-active");
    document.documentElement.style.removeProperty("--accent-dim");

    const cards = document.querySelectorAll(".theme-card");
    cards.forEach((card) => {
      const isTarget = card.getAttribute("data-theme-id") === themeName;
      card.classList.toggle("active", isTarget);
    });
    requestAnimationFrame(() => {
      const rw = this.rulerCanvas ? (parseFloat(this.rulerCanvas.style.width) || this.rulerCanvas.width || 800) : 800;
      this.renderRuler(rw);
    });
  }

  applyCustomAccent(hex: string, save = true) {
    if (!/^#[0-9A-Fa-f]{6}$/.test(hex) && !/^#[0-9A-Fa-f]{3}$/.test(hex)) return;
    
    // Normalize 3-digit hex to 6-digit
    let c = hex.replace("#", "").trim();
    if (c.length === 3) {
      c = c.split("").map((ch) => ch + ch).join("");
    }
    const fullHex = `#${c}`;

    const num = parseInt(c, 16);
    let r = (num >> 16) & 255;
    let g = (num >> 8) & 255;
    let b = num & 255;

    // Hover: 15% brighter
    const hr = Math.min(255, Math.max(0, Math.round(r * 1.15)));
    const hg = Math.min(255, Math.max(0, Math.round(g * 1.15)));
    const hb = Math.min(255, Math.max(0, Math.round(b * 1.15)));
    const hoverHex = `#${((1 << 24) + (hr << 16) + (hg << 8) + hb).toString(16).slice(1)}`;

    // Active: 15% darker
    const ar = Math.max(0, Math.round(r * 0.85));
    const ag = Math.max(0, Math.round(g * 0.85));
    const ab = Math.max(0, Math.round(b * 0.85));
    const activeHex = `#${((1 << 24) + (ar << 16) + (ag << 8) + ab).toString(16).slice(1)}`;

    const dimRgba = `rgba(${r}, ${g}, ${b}, 0.22)`;

    document.documentElement.style.setProperty("--accent", fullHex);
    document.documentElement.style.setProperty("--accent-hover", hoverHex);
    document.documentElement.style.setProperty("--accent-active", activeHex);
    document.documentElement.style.setProperty("--accent-dim", dimRgba);
    document.documentElement.setAttribute("data-theme", "custom");

    if (save) {
      localStorage.setItem("axion-theme", "custom");
      localStorage.setItem("axion-custom-accent", fullHex);
    }

    const cards = document.querySelectorAll(".theme-card");
    cards.forEach((card) => card.classList.remove("active"));
    requestAnimationFrame(() => {
      const rw = this.rulerCanvas ? (parseFloat(this.rulerCanvas.style.width) || this.rulerCanvas.width || 800) : 800;
      this.renderRuler(rw);
    });
  }

  showSettingsModal() {
    const existing = document.getElementById("settings-modal-overlay");
    if (existing) existing.remove();

    const currentStyle = localStorage.getItem("axion-ui-style") || "winui";
    const currentWindowControls = localStorage.getItem("axion-window-controls") || "auto";
    let currentTheme = localStorage.getItem("axion-theme") || "default";
    if (currentTheme === "amber" && !localStorage.getItem("axion-theme-explicit")) {
      currentTheme = "default";
      localStorage.setItem("axion-theme", "default");
      document.documentElement.setAttribute("data-theme", "default");
    }
    const defaultAccent = this.getDefaultAccentForStyle(currentStyle);
    const currentCustomHex = localStorage.getItem("axion-custom-accent") || defaultAccent;

    const uiStyles = [
      {
        id: "winui",
        name: "WinUI 3",
        badge: "Windows 11 Fluent 2",
        icon: "bi-microsoft",
        desc: "Fluent design with Segoe UI, subtle elevation, rounded controls, and modern Windows 11 aesthetics."
      },
      {
        id: "macos",
        name: "macOS",
        badge: "Apple Human Interface",
        icon: "bi-apple",
        desc: "Apple SF Pro typography, frosted glass styling, capsule segmented tabs, and left traffic lights."
      },
      {
        id: "libadwaita",
        name: "Libadwaita",
        badge: "GNOME 45+ Linux",
        icon: "bi-ubuntu",
        desc: "Linux GNOME dark charcoal palette, circular close button, and unified linked button groups."
      },
      {
        id: "legacy",
        name: "Legacy Dark",
        badge: "Studio Premiere Look",
        icon: "bi-film",
        desc: "Classic non-linear editor dark studio layout with compact high-density controls."
      }
    ];

    const windowCtrlOptions = [
      { id: "auto", name: "Follow UI Theme", icon: "bi-magic", desc: "Auto-adapt controls to chosen design system" },
      { id: "left", name: "macOS Traffic Lights", icon: "bi-record-circle-fill", desc: "Red, yellow, green buttons on top-left" },
      { id: "right", name: "Windows 11 Controls", icon: "bi-window", desc: "Minimize, maximize, close on top-right" },
      { id: "adwaita", name: "Libadwaita Controls", icon: "bi-circle", desc: "GNOME circular buttons on top-right" }
    ];

    const themes = [
      { id: "default", name: "Default (Follow Style)", hex: defaultAccent, desc: `Native accent for chosen UI style (${defaultAccent})` },
      { id: "winui-blue", name: "WinUI Blue", hex: "#007acc", desc: "Fluent 2 signature Windows 11 accent" },
      { id: "amber", name: "Precision Amber", hex: "#e06c28", desc: "Default high-impact industrial amber" },
      { id: "cyan", name: "Electric Cyan", hex: "#0284c7", desc: "Clean modern cybernetic blue" },
      { id: "purple", name: "Hyper Violet", hex: "#9333ea", desc: "Creative & vibrant motion styling" },
      { id: "emerald", name: "Studio Emerald", hex: "#059669", desc: "Audio mastering & pro workspace" },
      { id: "crimson", name: "Crimson Pulse", hex: "#e11d48", desc: "Dynamic cinematic high-contrast red" },
      { id: "gold", name: "Solar Gold", hex: "#d97706", desc: "Warm high-visibility golden amber" },
      { id: "cobalt", name: "Cobalt Royal", hex: "#2563eb", desc: "Classic non-linear editor deep blue" },
      { id: "rose", name: "Neon Rose", hex: "#db2777", desc: "Modern sharp synthwave accent" },
    ];

    const overlay = document.createElement("div");
    overlay.className = "app-modal-overlay";
    overlay.id = "settings-modal-overlay";

    overlay.innerHTML = `
      <div class="settings-modal-box">
        <div class="render-modal-header">
          <div class="render-modal-title">
            <i class="bi bi-palette-fill"></i>
            <span>Preferences & Appearance</span>
          </div>
          <button class="render-modal-close-btn" id="settings-close-btn" title="Close">
            <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
              <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
              <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
            </svg>
          </button>
        </div>

        <div class="settings-body">
          <!-- Section 1: UI Style & Design System -->
          <div class="settings-section-header">
            <div class="settings-section-title">
              <i class="bi bi-window-sidebar"></i>
              <span>UI Style & Design System</span>
            </div>
            <div class="settings-section-desc">
              Choose your preferred visual design framework. Each style customizes typography, corner radii, borders, and button dynamics.
            </div>
          </div>

          <div class="style-grid">
            ${uiStyles
              .map(
                (s) => `
              <div class="style-card ${s.id === currentStyle ? "active" : ""}" data-style-id="${s.id}">
                <div class="style-card-header">
                  <div class="style-card-title">
                    <i class="bi ${s.icon}"></i>
                    <span>${s.name}</span>
                  </div>
                  <div class="style-card-status">
                    <span class="style-card-badge">${s.badge}</span>
                    <i class="bi bi-check-circle-fill style-card-check"></i>
                  </div>
                </div>
                <div class="style-card-desc">${s.desc}</div>
              </div>
            `
              )
              .join("")}
          </div>

          <!-- Section 2: Window Controls Layout -->
          <div class="settings-section-header" style="margin-top: 10px;">
            <div class="settings-section-title">
              <i class="bi bi-layout-three-columns"></i>
              <span>Window Titlebar Controls</span>
            </div>
            <div class="settings-section-desc">
              Configure where and how window minimize, maximize, and close controls are placed.
            </div>
          </div>

          <div class="window-ctrl-group">
            ${windowCtrlOptions
              .map(
                (c) => `
              <div class="window-ctrl-card ${c.id === currentWindowControls ? "active" : ""}" data-ctrl-id="${c.id}" title="${c.desc}">
                <i class="bi ${c.icon}"></i>
                <span class="window-ctrl-name">${c.name}</span>
                <i class="bi bi-check-circle-fill window-ctrl-check"></i>
              </div>
            `
              )
              .join("")}
          </div>

          <!-- Section 3: Accent Color & Themes -->
          <div class="settings-section-header" style="margin-top: 10px;">
            <div class="settings-section-title">
              <i class="bi bi-palette2"></i>
              <span>Accent Color & Palette</span>
            </div>
            <div class="settings-section-desc">
              Pick a curated preset accent or select your own custom hex color for complete personalisation.
            </div>
          </div>

          <!-- Custom Color Picker Row -->
          <div class="custom-accent-row">
            <div class="custom-accent-preview" id="custom-accent-preview-box" style="background: ${currentTheme === "custom" ? currentCustomHex : "var(--accent)"};"></div>
            <input type="color" class="custom-color-input" id="custom-accent-picker" value="${currentCustomHex}">
            <input type="text" class="custom-hex-input" id="custom-accent-hex-input" value="${currentCustomHex}" maxlength="7" placeholder="#HEX">
            <button class="btn-custom-apply" id="btn-apply-custom-accent">Use Custom Accent</button>
            <span style="font-size: 11px; color: var(--text-muted); margin-left: auto;">Live preview supported</span>
          </div>

          <!-- Presets Grid -->
          <div class="theme-grid">
            ${themes
              .map(
                (t) => `
              <div class="theme-card ${currentTheme === t.id ? "active" : ""}" data-theme-id="${t.id}">
                <div class="theme-swatch" style="background: ${t.hex};"></div>
                <div class="theme-card-info">
                  <span class="theme-card-name">${t.name}</span>
                  <span class="theme-card-desc">${t.desc}</span>
                </div>
                <i class="bi bi-check-circle-fill theme-card-check"></i>
              </div>
            `
              )
              .join("")}
          </div>
        </div>

        <div class="render-modal-footer">
          <button class="btn-modal-confirm" id="settings-done-btn">Done</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector("#settings-close-btn")?.addEventListener("click", close);
    overlay.querySelector("#settings-done-btn")?.addEventListener("click", close);

    // Style switcher listeners
    overlay.querySelectorAll<HTMLElement>(".style-card").forEach((card) => {
      card.addEventListener("click", () => {
        const styleId = card.getAttribute("data-style-id");
        if (styleId) this.setUiStyle(styleId);
      });
    });

    // Window controls switcher listeners
    overlay.querySelectorAll<HTMLElement>(".window-ctrl-card").forEach((card) => {
      card.addEventListener("click", () => {
        const ctrlId = card.getAttribute("data-ctrl-id");
        if (ctrlId) this.setWindowControls(ctrlId);
      });
    });

    // Preset themes listeners
    overlay.querySelectorAll<HTMLElement>(".theme-card").forEach((card) => {
      card.addEventListener("click", () => {
        const themeId = card.getAttribute("data-theme-id");
        if (themeId) {
          this.setTheme(themeId);
          const chosen = themes.find((t) => t.id === themeId);
          const currentStyle = localStorage.getItem("axion-ui-style") || "winui";
          const activeHex = chosen ? chosen.hex : this.getDefaultAccentForStyle(currentStyle);
          const previewBox = overlay.querySelector<HTMLElement>("#custom-accent-preview-box");
          if (previewBox) previewBox.style.background = activeHex;
          if (pickerInput && activeHex.startsWith("#") && activeHex.length === 7) pickerInput.value = activeHex;
          if (hexInput && activeHex.startsWith("#")) hexInput.value = activeHex.toUpperCase();
        }
      });
    });

    // Custom accent color listeners
    const pickerInput = overlay.querySelector<HTMLInputElement>("#custom-accent-picker");
    const hexInput = overlay.querySelector<HTMLInputElement>("#custom-accent-hex-input");
    const previewBox = overlay.querySelector<HTMLElement>("#custom-accent-preview-box");
    const applyBtn = overlay.querySelector<HTMLButtonElement>("#btn-apply-custom-accent");

    pickerInput?.addEventListener("input", (e) => {
      const hex = (e.target as HTMLInputElement).value;
      if (hexInput) hexInput.value = hex.toUpperCase();
      if (previewBox) previewBox.style.background = hex;
      this.applyCustomAccent(hex, true);
    });

    hexInput?.addEventListener("input", (e) => {
      let val = (e.target as HTMLInputElement).value.trim();
      if (!val.startsWith("#")) val = "#" + val;
      if (/^#[0-9A-Fa-f]{6}$/.test(val)) {
        if (pickerInput) pickerInput.value = val;
        if (previewBox) previewBox.style.background = val;
        this.applyCustomAccent(val, true);
      }
    });

    applyBtn?.addEventListener("click", () => {
      let val = hexInput?.value.trim() || "#E06C28";
      if (!val.startsWith("#")) val = "#" + val;
      if (/^#[0-9A-Fa-f]{6}$/.test(val)) {
        this.applyCustomAccent(val, true);
      }
    });

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
  }

  showProjectSettingsModal() {
    const existing = document.getElementById("project-settings-modal-overlay");
    if (existing) existing.remove();

    const p = this.project || { width: 1920, height: 1080, fps: 30 };
    const curW = p.width || 1920;
    const curH = p.height || 1080;
    const curFps = p.fps || 30;

    const overlay = document.createElement("div");
    overlay.className = "app-modal-overlay";
    overlay.id = "project-settings-modal-overlay";

    overlay.innerHTML = `
      <div class="proj-settings-modal-box">
        <div class="render-modal-header">
          <div class="render-modal-title">
            <i class="bi bi-aspect-ratio"></i>
            <span>Project & Sequence Settings</span>
          </div>
          <button class="render-modal-close-btn" id="proj-settings-close-btn" title="Close">
            <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
              <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
              <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
            </svg>
          </button>
        </div>

        <div class="proj-settings-body">
          <!-- Preset Selector -->
          <div class="proj-field-group">
            <label class="proj-field-label">Resolution Preset</label>
            <select class="proj-field-select" id="proj-preset-select">
              <option value="1920x1080">1080p Standard (1920 &times; 1080) - 16:9</option>
              <option value="3840x2160">4K UHD (3840 &times; 2160) - 16:9</option>
              <option value="1280x720">720p HD (1280 &times; 720) - 16:9</option>
              <option value="1080x1920">1080p Vertical / Reels / TikTok (1080 &times; 1920) - 9:16</option>
              <option value="2160x3840">4K Vertical (2160 &times; 3840) - 9:16</option>
              <option value="1080x1080">Square Post (1080 &times; 1080) - 1:1</option>
              <option value="custom">Custom Dimensions</option>
            </select>
          </div>

          <!-- Custom Width x Height -->
          <div class="proj-field-group">
            <label class="proj-field-label">Dimensions (Width &times; Height)</label>
            <div class="proj-res-row">
              <input type="number" class="proj-field-input" id="proj-input-width" value="${curW}" min="128" max="7680" step="2" style="flex: 1;" />
              <span class="proj-res-sep">&times;</span>
              <input type="number" class="proj-field-input" id="proj-input-height" value="${curH}" min="128" max="4320" step="2" style="flex: 1;" />
              <span style="font-size: 11px; color: #64748b; font-family: var(--font-mono, monospace);">px</span>
            </div>
          </div>

          <!-- Framerate Selector -->
          <div class="proj-field-group">
            <label class="proj-field-label">Timebase / Sequence Framerate</label>
            <select class="proj-field-select" id="proj-select-fps">
              <option value="23.976">23.976 fps (Film Standard)</option>
              <option value="24">24.000 fps (Cinema)</option>
              <option value="25">25.000 fps (PAL Standard)</option>
              <option value="29.97">29.970 fps (NTSC Standard)</option>
              <option value="30">30.000 fps (Standard Web)</option>
              <option value="50">50.000 fps (PAL High Frame Rate)</option>
              <option value="59.94">59.940 fps (NTSC High Frame Rate)</option>
              <option value="60">60.000 fps (High Smoothness / Gaming)</option>
            </select>
          </div>
        </div>

        <div class="render-modal-footer">
          <button class="btn-modal-cancel" id="proj-settings-cancel-btn">Cancel</button>
          <button class="btn-modal-confirm" id="proj-settings-apply-btn">
            <i class="bi bi-check2"></i> Apply Settings
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const presetSelect = overlay.querySelector("#proj-preset-select") as HTMLSelectElement;
    const widthInput = overlay.querySelector("#proj-input-width") as HTMLInputElement;
    const heightInput = overlay.querySelector("#proj-input-height") as HTMLInputElement;
    const fpsSelect = overlay.querySelector("#proj-select-fps") as HTMLSelectElement;

    // Match preset to current dimensions if possible
    const currentPresetVal = `${curW}x${curH}`;
    if (presetSelect.querySelector(`option[value="${currentPresetVal}"]`)) {
      presetSelect.value = currentPresetVal;
    } else {
      presetSelect.value = "custom";
    }

    // Match fps
    const curFpsStr = curFps.toString();
    if (fpsSelect.querySelector(`option[value="${curFpsStr}"]`)) {
      fpsSelect.value = curFpsStr;
    } else if (fpsSelect.querySelector(`option[value="${Math.round(curFps)}"]`)) {
      fpsSelect.value = Math.round(curFps).toString();
    }

    presetSelect.addEventListener("change", () => {
      const val = presetSelect.value;
      if (val !== "custom") {
        const [w, h] = val.split("x").map(Number);
        widthInput.value = w.toString();
        heightInput.value = h.toString();
      }
    });

    const onDimensionInput = () => {
      const match = `${widthInput.value}x${heightInput.value}`;
      if (presetSelect.querySelector(`option[value="${match}"]`)) {
        presetSelect.value = match;
      } else {
        presetSelect.value = "custom";
      }
    };
    widthInput.addEventListener("input", onDimensionInput);
    heightInput.addEventListener("input", onDimensionInput);

    const close = () => overlay.remove();
    overlay.querySelector("#proj-settings-close-btn")?.addEventListener("click", close);
    overlay.querySelector("#proj-settings-cancel-btn")?.addEventListener("click", close);

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });

    overlay.querySelector("#proj-settings-apply-btn")?.addEventListener("click", async () => {
      const w = parseInt(widthInput.value, 10);
      const h = parseInt(heightInput.value, 10);
      const fps = parseFloat(fpsSelect.value);

      if (isNaN(w) || w < 128 || w > 7680 || isNaN(h) || h < 128 || h > 4320) {
        alert("Invalid resolution! Width and height must be between 128 and 7680.");
        return;
      }
      if (isNaN(fps) || fps < 1 || fps > 120) {
        alert("Invalid framerate!");
        return;
      }

      try {
        this.project = await invoke<Project>("set_project_settings", {
          width: w,
          height: h,
          fps: fps,
        });

        // Update format badge
        const badge = document.getElementById("titlebar-format-badge");
        if (badge) {
          badge.textContent = `${this.project.height}p ${Math.round(this.project.fps)}fps`;
        }

        // Re-render
        this.renderTimeline();
        this.renderCurrentFrame(false);
        close();
      } catch (err) {
        console.error("set_project_settings error:", err);
        alert(`Failed to update project settings: ${err}`);
      }
    });
  }

  updateMaximizeIcon(isMax: boolean) {
    const appEl = document.getElementById("app");
    if (isMax) {
      appEl?.classList.add("is-maximized");
    } else {
      appEl?.classList.remove("is-maximized");
    }

    const maxBtn = document.getElementById("btn-win-maximize");
    if (maxBtn) {
      maxBtn.setAttribute("title", isMax ? "Restore Down" : "Maximize");
      if (isMax) {
        maxBtn.innerHTML = `
          <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
            <path d="M2.5 3.5V2A1.5 1.5 0 0 1 4 0.5H8A1.5 1.5 0 0 1 9.5 2V6A1.5 1.5 0 0 1 8 7.5H6.5" stroke="currentColor" stroke-width="1"/>
            <rect x="0.5" y="2.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1"/>
          </svg>
        `;
      } else {
        maxBtn.innerHTML = `
          <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
            <rect x="0.5" y="0.5" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="1"/>
          </svg>
        `;
      }
    }

    const adwMaxBtn = document.getElementById("btn-adw-maximize");
    if (adwMaxBtn) {
      adwMaxBtn.setAttribute("title", isMax ? "Restore" : "Maximize");
      if (isMax) {
        adwMaxBtn.innerHTML = `
          <svg viewBox="0 0 16 16" width="10" height="10" fill="none">
            <path d="M5 2.5h8.5v8.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            <rect x="2.5" y="5" width="8.5" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.8"/>
          </svg>
        `;
      } else {
        adwMaxBtn.innerHTML = `
          <svg viewBox="0 0 16 16" width="10" height="10" fill="none">
            <rect x="3" y="3" width="10" height="10" rx="1.8" stroke="currentColor" stroke-width="1.8"/>
          </svg>
        `;
      }
    }
  }

  setupDesktopMenuBar() {
    const triggers = document.querySelectorAll<HTMLElement>(".desktop-menu-bar .menu-trigger");

    const closeAllMenus = () => {
      triggers.forEach((t) => t.classList.remove("active"));
    };

    triggers.forEach((trigger) => {
      trigger.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest(".desktop-dropdown")) return;
        e.stopPropagation();
        const wasActive = trigger.classList.contains("active");
        closeAllMenus();
        if (!wasActive) {
          trigger.classList.add("active");
        }
      });

      trigger.addEventListener("mouseenter", () => {
        const anyActive = Array.from(triggers).some((t) => t.classList.contains("active"));
        if (anyActive) {
          closeAllMenus();
          trigger.classList.add("active");
        }
      });
    });

    document.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest(".desktop-menu-bar")) {
        closeAllMenus();
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.code === "Escape") {
        closeAllMenus();
      }
    });

    document.querySelectorAll<HTMLElement>(".desktop-menu-bar .menu-action").forEach((actionEl) => {
      actionEl.addEventListener("click", (e) => {
        e.stopPropagation();
        const action = actionEl.getAttribute("data-action");
        closeAllMenus();
        if (!action) return;

        switch (action) {
          case "new-project":
            this.newProject();
            break;
          case "open-project":
            this.openProject();
            break;
          case "save-project":
            this.saveProject();
            break;
          case "save-project-as":
            this.saveProjectAs();
            break;
          case "new-adjustment-layer":
            this.addAdjustmentLayer();
            break;
          case "import-media":
            this.importMediaDialog();
            break;
          case "export-video":
            this.exportVideo();
            break;
          case "project-settings":
            this.showProjectSettingsModal();
            break;
          case "settings":
            this.showSettingsModal();
            break;
          case "exit-app":
            invoke("window_close").catch(console.error);
            break;
          case "undo":
            this.undo();
            break;
          case "redo":
            this.redo();
            break;
          case "tool-select":
            this.setTool("select");
            break;
          case "tool-razor":
            this.setTool("razor");
            break;
          case "split-clip":
            this.splitClipAtPlayhead();
            break;
          case "delete-clip":
            this.deleteSelectedClips();
            break;
          case "ripple-delete":
            this.rippleDeleteSelectedClips();
            break;
          case "close-gaps":
            this.closeAllGaps();
            break;
          case "separate-audio":
            this.separateAudioSelected();
            break;
          case "restore-audio":
            this.restoreClipAudio();
            break;
          case "toggle-enabled":
            this.toggleSelectedClipsEnabled();
            break;
          case "mark-in":
            this.setMarkIn();
            break;
          case "mark-out":
            this.setMarkOut();
            break;
          case "clear-in-out":
            this.clearInOut();
            break;
          case "toggle-loop":
            this.toggleLoopRange();
            break;
          case "add-marker":
            this.handleMarkerShortcut();
            break;
          case "play-pause":
            this.togglePlayback();
            break;
          case "jump-start":
            this.seek(0);
            break;
          case "step-back":
            this.stepFrame(-1);
            break;
          case "step-fwd":
            this.stepFrame(1);
            break;
          case "toggle-snap":
            this.isSnapping = !this.isSnapping;
            this.snapBtn.classList.toggle("active", this.isSnapping);
            break;
          case "view-grid":
            this.mediaViewMode = "grid";
            this.btnMediaGrid.classList.add("active");
            this.btnMediaList.classList.remove("active");
            this.renderMediaBin();
            break;
          case "view-list":
            this.mediaViewMode = "list";
            this.btnMediaList.classList.add("active");
            this.btnMediaGrid.classList.remove("active");
            this.renderMediaBin();
            break;
          case "zoom-in":
            this.zoomBy(10);
            break;
          case "zoom-out":
            this.zoomBy(-10);
            break;
          case "zoom-reset":
            this.resetZoom();
            break;
          case "sysinfo":
            this.showSystemInfoModal();
            break;
          case "shortcuts-help":
            this.showShortcutsModal();
            break;
          case "about":
            this.showAboutModal();
            break;
        }
      });
    });
  }

  zoomBy(delta: number) {
    const newZoom = Math.max(10, Math.min(150, this.pixelsPerSecond + delta));
    this.pixelsPerSecond = newZoom;
    this.zoomSlider.value = newZoom.toString();
    this.zoomLabel.textContent = `${newZoom}px/s`;
    this.renderTimeline();
    this.updatePlayheadPosition();
  }

  resetZoom() {
    this.pixelsPerSecond = 40;
    this.zoomSlider.value = "40";
    this.zoomLabel.textContent = "40px/s";
    this.renderTimeline();
    this.updatePlayheadPosition();
  }

  showShortcutsModal() {
    const existing = document.getElementById("shortcuts-modal-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.className = "app-modal-overlay";
    overlay.id = "shortcuts-modal-overlay";

    overlay.innerHTML = `
      <div class="shortcuts-modal-box">
        <div class="render-modal-header">
          <div class="render-modal-title">
            <i class="bi bi-keyboard"></i>
            <span>Keyboard Shortcuts Guide</span>
          </div>
          <button class="render-modal-close-btn" id="shortcuts-close-btn" title="Close">
            <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
              <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
              <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
            </svg>
          </button>
        </div>

        <div class="shortcuts-body">
          <div class="shortcuts-category">
            <div class="category-title"><i class="bi bi-play-circle"></i> Playback & Timeline</div>
            <div class="shortcut-list">
              <div class="shortcut-row"><span>Play / Pause</span><kbd>Space</kbd></div>
              <div class="shortcut-row"><span>Jump to Beginning</span><kbd>Home</kbd></div>
              <div class="shortcut-row"><span>Jump to End</span><kbd>End</kbd></div>
              <div class="shortcut-row"><span>Step 1 Frame Backward</span><kbd>Left</kbd></div>
              <div class="shortcut-row"><span>Step 1 Frame Forward</span><kbd>Right</kbd></div>
              <div class="shortcut-row"><span>Toggle Snapping</span><kbd>S</kbd></div>
              <div class="shortcut-row"><span>Zoom In Timeline</span><kbd>+</kbd></div>
              <div class="shortcut-row"><span>Zoom Out Timeline</span><kbd>-</kbd></div>
              <div class="shortcut-row"><span>Reset Timeline Zoom</span><kbd>\\</kbd></div>
            </div>
          </div>

          <div class="shortcuts-category">
            <div class="category-title"><i class="bi bi-scissors"></i> Tools & Editing</div>
            <div class="shortcut-list">
              <div class="shortcut-row"><span>Selection Tool</span><kbd>V</kbd></div>
              <div class="shortcut-row"><span>Razor Cut Tool</span><kbd>C</kbd></div>
              <div class="shortcut-row"><span>Cut Clip at Playhead (Add Edit)</span><kbd>Ctrl+K</kbd></div>
              <div class="shortcut-row"><span>Delete Selected Clip</span><kbd>Del</kbd></div>
              <div class="shortcut-row"><span>Ripple Delete</span><kbd>Shift+Del</kbd></div>
              <div class="shortcut-row"><span>Enable / Disable Clip</span><kbd>Shift+E</kbd></div>
            </div>
          </div>

          <div class="shortcuts-category">
            <div class="category-title"><i class="bi bi-arrows-move"></i> Motion & Keyframing</div>
            <div class="shortcut-list">
              <div class="shortcut-row"><span>Add / Toggle Keyframe</span><kbd>K</kbd></div>
              <div class="shortcut-row"><span>Previous Keyframe</span><kbd>[</kbd></div>
              <div class="shortcut-row"><span>Next Keyframe</span><kbd>]</kbd></div>
              <div class="shortcut-row"><span>Scale (Zoom) Step</span><kbd>Alt+Up / Down</kbd></div>
              <div class="shortcut-row"><span>Rotate Step</span><kbd>Alt+Left / Right</kbd></div>
              <div class="shortcut-row"><span>Reset Transform</span><kbd>Alt+R</kbd></div>
            </div>
          </div>

          <div class="shortcuts-category">
            <div class="category-title"><i class="bi bi-bookmark-check"></i> In/Out & Markers</div>
            <div class="shortcut-list">
              <div class="shortcut-row"><span>Set Mark In</span><kbd>I</kbd></div>
              <div class="shortcut-row"><span>Set Mark Out</span><kbd>O</kbd></div>
              <div class="shortcut-row"><span>Clear In / Out Range</span><kbd>Alt+X</kbd></div>
              <div class="shortcut-row"><span>Toggle Loop Range</span><kbd>Ctrl+L</kbd></div>
              <div class="shortcut-row"><span>Add / Edit Marker</span><kbd>M</kbd></div>
            </div>
          </div>

          <div class="shortcuts-category">
            <div class="category-title"><i class="bi bi-folder2"></i> File & Project</div>
            <div class="shortcut-list">
              <div class="shortcut-row"><span>New Project</span><kbd>Ctrl+N</kbd></div>
              <div class="shortcut-row"><span>Open Project</span><kbd>Ctrl+O</kbd></div>
              <div class="shortcut-row"><span>Save Project</span><kbd>Ctrl+S</kbd></div>
              <div class="shortcut-row"><span>Save Project As</span><kbd>Ctrl+Shift+S</kbd></div>
              <div class="shortcut-row"><span>Import Media</span><kbd>Ctrl+I</kbd></div>
              <div class="shortcut-row"><span>Export MP4 Video</span><kbd>Ctrl+M</kbd></div>
              <div class="shortcut-row"><span>New Adjustment Layer</span><kbd>Ctrl+Alt+A</kbd></div>
              <div class="shortcut-row"><span>Undo</span><kbd>Ctrl+Z</kbd></div>
              <div class="shortcut-row"><span>Redo</span><kbd>Ctrl+Shift+Z</kbd></div>
              <div class="shortcut-row"><span>Preferences & Settings</span><kbd>Ctrl+,</kbd></div>
            </div>
          </div>
        </div>

        <div class="render-modal-footer">
          <button class="btn-modal-confirm" id="shortcuts-done-btn">Got It</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector("#shortcuts-close-btn")?.addEventListener("click", close);
    overlay.querySelector("#shortcuts-done-btn")?.addEventListener("click", close);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
  }

  showAboutModal() {
    const existing = document.getElementById("about-modal-overlay");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.className = "app-modal-overlay";
    overlay.id = "about-modal-overlay";

    overlay.innerHTML = `
      <div class="about-modal-box">
        <div class="about-banner" style="position: relative;">
          <button class="render-modal-close-btn about-modal-close-btn" id="about-close-btn" title="Close">
            <svg class="win-icon" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
              <line x1="0.5" y1="0.5" x2="9.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
              <line x1="9.5" y1="0.5" x2="0.5" y2="9.5" stroke="currentColor" stroke-width="1"/>
            </svg>
          </button>
          <div class="about-icon-ring">
            <i class="bi bi-film"></i>
          </div>
          <h2 class="about-app-title">AXION STUDIO</h2>
          <span class="about-app-tagline">High-Performance Non-Linear Video Editor & Motion Graphics Engine</span>
          <div class="about-version-badge">v0.1.0-alpha (Build 2026.10)</div>
        </div>

        <div class="about-content">
          <div class="about-feature-item">
            <i class="bi bi-cpu-fill"></i>
            <div>
              <strong>Rust Native Core</strong>
              <span>High-throughput multi-threaded timeline engine built with Rust and Tauri 2.0.</span>
            </div>
          </div>
          <div class="about-feature-item">
            <i class="bi bi-gpu-card"></i>
            <div>
              <strong>Hardware Accelerated Rendering</strong>
              <span>FFmpeg NVENC / AMF / QSV pipeline with sub-frame precision audio and video sync.</span>
            </div>
          </div>
          <div class="about-feature-item">
            <i class="bi bi-layers-fill"></i>
            <div>
              <strong>Multi-Track Compositing</strong>
              <span>Full support for multi-track video overlay, detached audio channels, and keyframe automation.</span>
            </div>
          </div>
        </div>

        <div class="about-footer-row">
          <span class="about-copyright">&copy; 2026 Axion Studio. All rights reserved.</span>
          <button class="btn-modal-confirm" id="about-done-btn">Close</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector("#about-done-btn")?.addEventListener("click", close);
    overlay.querySelector("#about-close-btn")?.addEventListener("click", close);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
  }

  // ==========================================================================
  // Tool Switching (Select vs Razor)
  // ==========================================================================
  setTool(tool: "select" | "razor") {
    this.activeTool = tool;
    if (tool === "select") {
      this.btnToolSelect?.classList.add("active");
      this.btnToolRazor?.classList.remove("active");
      this.timelineContentArea?.classList.remove("tool-razor");
      if (this.razorGuideLine) this.razorGuideLine.style.display = "none";
    } else {
      this.btnToolRazor?.classList.add("active");
      this.btnToolSelect?.classList.remove("active");
      this.timelineContentArea?.classList.add("tool-razor");
    }
  }

  // ==========================================================================
  // In / Out Work Area Range & Loop Playback
  // ==========================================================================
  setMarkIn(timeSec?: number) {
    const t = timeSec !== undefined ? timeSec : (this.previewMode === "source" ? this.sourcePlayhead : this.playhead);
    this.markIn = Math.max(0, t);
    if (this.markOut !== null && this.markOut <= this.markIn) {
      this.markOut = this.markIn + 1.0;
    }
    this.updateInOutVisuals();
  }

  setMarkOut(timeSec?: number) {
    const t = timeSec !== undefined ? timeSec : (this.previewMode === "source" ? this.sourcePlayhead : this.playhead);
    this.markOut = Math.max(0, t);
    if (this.markIn !== null && this.markIn >= this.markOut) {
      this.markIn = Math.max(0, this.markOut - 1.0);
    }
    this.updateInOutVisuals();
  }

  clearInOut() {
    this.markIn = null;
    this.markOut = null;
    this.updateInOutVisuals();
  }

  toggleLoopRange() {
    this.isLooping = !this.isLooping;
    if (this.btnLoopRange) {
      this.btnLoopRange.classList.toggle("active", this.isLooping);
    }
  }

  updateInOutVisuals() {
    if (!this.rulerInOutBand || !this.rulerInHandle || !this.rulerOutHandle) return;

    if (this.markIn === null && this.markOut === null) {
      this.rulerInOutBand.style.display = "none";
      this.rulerInHandle.style.display = "none";
      this.rulerOutHandle.style.display = "none";
      return;
    }

    const startSec = this.markIn !== null ? this.markIn : 0;
    const dpr = window.devicePixelRatio || 1;
    const rulerLogicalWidth = this.rulerCanvas ? this.rulerCanvas.width / dpr : 800;
    const endSec = this.markOut !== null ? this.markOut : (rulerLogicalWidth / this.pixelsPerSecond);

    const leftPx = startSec * this.pixelsPerSecond;
    const rightPx = endSec * this.pixelsPerSecond;
    const widthPx = Math.max(0, rightPx - leftPx);

    this.rulerInOutBand.style.display = "block";
    this.rulerInOutBand.style.left = `${leftPx}px`;
    this.rulerInOutBand.style.width = `${widthPx}px`;

    if (this.markIn !== null) {
      this.rulerInHandle.style.display = "flex";
      this.rulerInHandle.style.left = `${leftPx}px`;
    } else {
      this.rulerInHandle.style.display = "none";
    }

    if (this.markOut !== null) {
      this.rulerOutHandle.style.display = "flex";
      this.rulerOutHandle.style.left = `${rightPx}px`;
    } else {
      this.rulerOutHandle.style.display = "none";
    }
  }

  // ==========================================================================
  // Timeline Markers Management
  // ==========================================================================
  renderMarkers() {
    if (!this.rulerMarkersContainer) return;
    this.rulerMarkersContainer.innerHTML = "";

    const markers = this.project?.markers || [];
    for (const marker of markers) {
      const leftPx = marker.time * this.pixelsPerSecond;

      const markerPin = document.createElement("div");
      markerPin.className = "timeline-marker-pin";
      markerPin.style.left = `${leftPx}px`;
      markerPin.dataset.markerId = marker.id;

      const head = document.createElement("div");
      head.className = "timeline-marker-head";
      head.style.background = marker.color || "#38bdf8";

      const tooltip = document.createElement("div");
      tooltip.className = "timeline-marker-tooltip";
      tooltip.textContent = `${marker.name} (${this.formatTimecode(marker.time)})`;

      markerPin.appendChild(head);
      markerPin.appendChild(tooltip);

      // Click: Jump playhead to marker
      markerPin.addEventListener("click", (e) => {
        e.stopPropagation();
        this.seek(marker.time);
      });

      // Double Click: Open edit modal
      markerPin.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.promptEditMarker(marker);
      });

      this.rulerMarkersContainer.appendChild(markerPin);
    }
  }

  handleMarkerShortcut() {
    const thresholdSec = 0.15;
    const existing = this.project?.markers?.find((m) => Math.abs(m.time - this.playhead) < thresholdSec);
    if (existing) {
      this.promptEditMarker(existing);
    } else {
      this.promptEditMarker(undefined, this.playhead);
    }
  }

  promptEditMarker(marker?: Marker, timeSec?: number) {
    if (!this.appModalOverlay) return;

    const isNew = !marker;
    const markerTime = marker ? marker.time : (timeSec !== undefined ? timeSec : this.playhead);
    const existingCount = (this.project?.markers?.length || 0) + 1;
    let selectedColor = marker ? marker.color : "#38bdf8";

    const colors = [
      { name: "Sky", hex: "#38bdf8" },
      { name: "Emerald", hex: "#10b981" },
      { name: "Amber", hex: "#f59e0b" },
      { name: "Rose", hex: "#f43f5e" },
      { name: "Purple", hex: "#a855f7" },
    ];

    const colorPillsHtml = colors
      .map(
        (c) => `
        <button type="button" class="marker-color-btn ${c.hex === selectedColor ? "selected" : ""}" data-color="${c.hex}" style="width: 24px; height: 24px; border-radius: 50%; background: ${c.hex}; border: 2px solid ${c.hex === selectedColor ? "#fff" : "transparent"}; cursor: pointer; box-shadow: 0 0 6px ${c.hex}66; transition: transform 0.1s ease;" title="${c.name}"></button>
      `
      )
      .join("");

    this.appModalOverlay.innerHTML = `
      <div class="app-modal-container" style="max-width: 380px;">
        <div class="modal-header-row info">
          <i class="bi bi-geo-alt-fill" id="marker-dialog-icon" style="color: ${selectedColor};"></i>
          <span>${isNew ? "Add Timeline Marker" : "Edit Timeline Marker"}</span>
        </div>
        <div style="display: flex; flex-direction: column; gap: 14px;">
          <div>
            <label style="font-size: 11px; font-weight: 600; color: var(--text-muted); display: block; margin-bottom: 5px;">Marker Name</label>
            <input type="text" id="marker-name-input" class="track-name-input" value="${marker?.name || `Marker ${existingCount}`}" style="width: 100%; box-sizing: border-box; font-size: 13px; padding: 6px 10px; background: #0f1217; border: 1px solid var(--border-strong); border-radius: 4px; color: #fff;" />
          </div>
          <div>
            <label style="font-size: 11px; font-weight: 600; color: var(--text-muted); display: block; margin-bottom: 5px;">Timestamp</label>
            <input type="text" id="marker-time-input" class="track-name-input" value="${this.formatTimecode(markerTime)} (${markerTime.toFixed(2)}s)" style="width: 100%; box-sizing: border-box; font-size: 12px; font-family: var(--font-mono); padding: 6px 10px; background: #0f1217; border: 1px solid var(--border-strong); border-radius: 4px; color: var(--text-muted);" readonly />
          </div>
          <div>
            <label style="font-size: 11px; font-weight: 600; color: var(--text-muted); display: block; margin-bottom: 6px;">Color Tag</label>
            <div id="marker-palette" style="display: flex; gap: 10px; align-items: center;">
              ${colorPillsHtml}
            </div>
          </div>
        </div>
        <div class="modal-btn-row" style="margin-top: 8px;">
          ${
            !isNew
              ? `<button class="btn-modal-cancel" id="btn-marker-dialog-delete" style="margin-right: auto; color: #ef4444; border-color: rgba(239, 68, 68, 0.4);">
                  <i class="bi bi-trash"></i> Delete
                 </button>`
              : ""
          }
          <button class="btn-modal-cancel" id="btn-marker-dialog-cancel">Cancel</button>
          <button class="btn-modal-confirm" id="btn-marker-dialog-save">
            <i class="bi bi-check-lg"></i> ${isNew ? "Add Marker" : "Save"}
          </button>
        </div>
      </div>
    `;

    this.appModalOverlay.style.display = "flex";

    const nameInput = document.getElementById("marker-name-input") as HTMLInputElement;
    nameInput?.focus();
    nameInput?.select();

    // Color buttons
    const palette = document.getElementById("marker-palette");
    palette?.querySelectorAll(".marker-color-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedColor = (btn as HTMLElement).dataset.color || "#38bdf8";
        palette.querySelectorAll(".marker-color-btn").forEach((b) => {
          (b as HTMLElement).style.borderColor = (b as HTMLElement).dataset.color === selectedColor ? "#fff" : "transparent";
        });
        const icon = document.getElementById("marker-dialog-icon");
        if (icon) icon.style.color = selectedColor;
      });
    });

    // Delete button
    document.getElementById("btn-marker-dialog-delete")?.addEventListener("click", async () => {
      this.hideModal();
      if (marker) {
        await this.deleteMarker(marker.id);
      }
    });

    // Cancel button
    document.getElementById("btn-marker-dialog-cancel")?.addEventListener("click", () => {
      this.hideModal();
    });

    // Save button
    const saveMarker = async () => {
      const name = nameInput.value.trim() || (marker?.name || `Marker ${existingCount}`);
      this.hideModal();

      try {
        if (marker) {
          this.project = await invoke<Project>("update_marker", {
            id: marker.id,
            time: marker.time,
            name,
            color: selectedColor,
          });
        } else {
          this.project = await invoke<Project>("add_marker", {
            time: markerTime,
            name,
            color: selectedColor,
          });
        }
        this.renderTimeline();
      } catch (err) {
        console.error("Save marker error:", err);
      }
    };

    document.getElementById("btn-marker-dialog-save")?.addEventListener("click", saveMarker);
    nameInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveMarker();
      }
    });
  }

  showMarkerContextMenu(e: MouseEvent, marker: Marker) {
    this.showContextMenu(e, [
      { header: `Marker: ${marker.name}` },
      {
        icon: "bi-geo-alt-fill",
        label: "Jump Playhead Here",
        action: () => this.seek(marker.time),
      },
      {
        icon: "bi-pencil",
        label: "Edit Marker...",
        action: () => this.promptEditMarker(marker),
      },
      {
        icon: "bi-trash",
        label: "Delete Marker",
        danger: true,
        action: () => this.deleteMarker(marker.id),
      },
      { divider: true },
      {
        icon: "bi-x-circle",
        label: "Clear All Markers",
        danger: true,
        action: () => this.clearAllMarkers(),
      },
    ]);
  }

  async deleteMarker(id: string) {
    try {
      this.project = await invoke<Project>("delete_marker", { id });
      this.renderTimeline();
    } catch (err) {
      console.error("Delete marker failed:", err);
    }
  }

  async clearAllMarkers() {
    try {
      this.project = await invoke<Project>("clear_markers");
      this.renderTimeline();
    } catch (err) {
      console.error("Clear markers failed:", err);
    }
  }

  // ==========================================================================
  // Razor Click-to-Cut & Snapping Helpers
  // ==========================================================================
  async cutClipAtTime(clipId: string, splitTime: number) {
    try {
      await invoke("cut_clip", { clipId, splitTime });
      await this.fetchProject();
    } catch (err) {
      await this.showAlert("Razor Cut Failed", `Could not cut clip at this position:\n${err}`, "error");
    }
  }

  collectSnapTargets(ignoreClipIds?: Set<string>): number[] {
    const targets: number[] = [0, this.playhead];
    if (this.markIn !== null) targets.push(this.markIn);
    if (this.markOut !== null) targets.push(this.markOut);

    if (this.project?.markers) {
      for (const m of this.project.markers) {
        targets.push(m.time);
      }
    }

    if (this.project?.subtitles) {
      for (const s of this.project.subtitles) {
        if (ignoreClipIds && ignoreClipIds.has(s.id)) continue;
        targets.push(s.start);
        targets.push(s.end);
      }
    }

    if (this.project) {
      const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];
      for (const track of allTracks) {
        for (const c of track.clips) {
          if (ignoreClipIds && ignoreClipIds.has(c.id)) continue;
          targets.push(c.timeline_in);
          targets.push(c.timeline_out);
        }
      }
    }

    return targets;
  }

  // ==========================================================================
  // Subtitle & Captions System (Manual & AI Automatic Captioning)
  // ==========================================================================

  getDefaultSubtitleStyle(): SubtitleStyle {
    return {
      font_family: "Montserrat, system-ui, sans-serif",
      font_size: 46,
      font_weight: "800",
      text_transform: "uppercase",
      color: "#ffffff",
      stroke_color: "#000000",
      stroke_width: 4,
      stroke_enabled: true,
      bg_color: "rgba(0, 0, 0, 0.65)",
      bg_enabled: false,
      bg_padding: 8,
      bg_radius: 6,
      shadow_color: "rgba(0, 0, 0, 0.9)",
      shadow_blur: 4,
      shadow_offset_x: 2,
      shadow_offset_y: 2,
      shadow_enabled: true,
      position_y: 82,
      align: "center",
      highlight_enabled: true,
      highlight_color: "#fbbf24",
      highlight_bg: "rgba(251, 191, 36, 0.3)",
      highlight_style: "scale",
    };
  }

  drawSubtitles(width: number, height: number) {
    if (!this.project || !this.project.subtitles || this.project.subtitles.length === 0) return;

    const activeSub = this.project.subtitles.find(
      (s) => this.playhead >= s.start && this.playhead <= s.end
    );
    if (!activeSub || !activeSub.text.trim()) return;

    const style = this.project.subtitle_style || this.getDefaultSubtitleStyle();
    const scale = height / 1080;
    const fontSize = Math.max(12, Math.round((style.font_size || 42) * scale));
    const fontStr = `${style.font_weight || "700"} ${fontSize}px ${style.font_family || "Inter, system-ui, sans-serif"}`;

    this.ctx.save();
    this.ctx.font = fontStr;
    this.ctx.textBaseline = "middle";

    // Prepare words for karaoke word-by-word highlight
    let words: SubtitleWord[] = activeSub.words || [];
    if (!words || words.length === 0) {
      const rawWords = activeSub.text.trim().split(/\s+/);
      const subDur = Math.max(0.1, activeSub.end - activeSub.start);
      const wordDur = subDur / Math.max(1, rawWords.length);
      words = rawWords.map((w, idx) => ({
        word: w,
        start: activeSub.start + idx * wordDur,
        end: activeSub.start + (idx + 1) * wordDur,
      }));
    }

    const spaceWidth = this.ctx.measureText(" ").width;
    const maxWidth = width * 0.85;

    // Line wrapping with word objects
    interface MeasuredWord {
      word: SubtitleWord;
      displayText: string;
      width: number;
    }
    const lines: MeasuredWord[][] = [];
    let currentLine: MeasuredWord[] = [];
    let currentLineWidth = 0;

    for (const w of words) {
      const displayText = style.text_transform === "uppercase" ? w.word.toUpperCase() : w.word;
      const wWidth = this.ctx.measureText(displayText).width;

      if (currentLine.length > 0 && currentLineWidth + spaceWidth + wWidth > maxWidth) {
        lines.push(currentLine);
        currentLine = [{ word: w, displayText, width: wWidth }];
        currentLineWidth = wWidth;
      } else {
        currentLine.push({ word: w, displayText, width: wWidth });
        currentLineWidth += (currentLine.length > 1 ? spaceWidth : 0) + wWidth;
      }
    }
    if (currentLine.length > 0) {
      lines.push(currentLine);
    }

    const lineHeight = fontSize * 1.35;
    const totalBlockHeight = lines.length * lineHeight;
    const targetCenterY = height * (Math.min(98, Math.max(10, style.position_y)) / 100);
    let currentY = targetCenterY - totalBlockHeight / 2 + lineHeight / 2;

    for (const line of lines) {
      let lineWidth = 0;
      for (let i = 0; i < line.length; i++) {
        lineWidth += line[i].width + (i > 0 ? spaceWidth : 0);
      }

      let lineStartX = (width - lineWidth) / 2;
      if (style.align === "left") {
        lineStartX = width * 0.08;
      } else if (style.align === "right") {
        lineStartX = width * 0.92 - lineWidth;
      }

      // Background Box behind the line
      if (style.bg_enabled) {
        const padX = (style.bg_padding || 8) * scale;
        const padY = (style.bg_padding || 4) * scale;
        const radius = (style.bg_radius || 6) * scale;
        this.ctx.save();
        this.ctx.fillStyle = style.bg_color || "rgba(0, 0, 0, 0.65)";
        this.ctx.beginPath();
        if (typeof this.ctx.roundRect === "function") {
          this.ctx.roundRect(
            lineStartX - padX,
            currentY - lineHeight / 2 - padY,
            lineWidth + padX * 2,
            lineHeight + padY * 2,
            radius
          );
        } else {
          this.ctx.rect(
            lineStartX - padX,
            currentY - lineHeight / 2 - padY,
            lineWidth + padX * 2,
            lineHeight + padY * 2
          );
        }
        this.ctx.fill();
        this.ctx.restore();
      }

      let wordX = lineStartX;
      for (const item of line) {
        const isWordActive = this.playhead >= item.word.start && this.playhead < item.word.end;
        const isHighlighted = style.highlight_enabled && isWordActive;

        // Active Word Pill Background
        if (isHighlighted && style.highlight_bg) {
          const pillPadX = 6 * scale;
          const pillPadY = 3 * scale;
          this.ctx.save();
          this.ctx.fillStyle = style.highlight_bg;
          this.ctx.beginPath();
          if (typeof this.ctx.roundRect === "function") {
            this.ctx.roundRect(
              wordX - pillPadX,
              currentY - fontSize * 0.6 - pillPadY,
              item.width + pillPadX * 2,
              fontSize * 1.2 + pillPadY * 2,
              4 * scale
            );
          } else {
            this.ctx.rect(
              wordX - pillPadX,
              currentY - fontSize * 0.6 - pillPadY,
              item.width + pillPadX * 2,
              fontSize * 1.2 + pillPadY * 2
            );
          }
          this.ctx.fill();
          this.ctx.restore();
        }

        const textColor = isHighlighted ? (style.highlight_color || "#fbbf24") : (style.color || "#ffffff");

        this.ctx.save();
        if (isHighlighted && style.highlight_style === "scale") {
          this.ctx.translate(wordX + item.width / 2, currentY);
          this.ctx.scale(1.15, 1.15);
          this.ctx.translate(-(wordX + item.width / 2), -currentY);
        }

        // Drop shadow
        if (style.shadow_enabled) {
          this.ctx.shadowColor = style.shadow_color || "rgba(0, 0, 0, 0.9)";
          this.ctx.shadowBlur = (style.shadow_blur || 4) * scale;
          this.ctx.shadowOffsetX = (style.shadow_offset_x || 2) * scale;
          this.ctx.shadowOffsetY = (style.shadow_offset_y || 2) * scale;
        }

        // Text Outline / Stroke
        if (style.stroke_enabled) {
          this.ctx.strokeStyle = style.stroke_color || "#000000";
          this.ctx.lineWidth = Math.max(1, (style.stroke_width || 4) * scale);
          this.ctx.lineJoin = "round";
          this.ctx.miterLimit = 2;
          this.ctx.strokeText(item.displayText, wordX, currentY);
        }

        // Fill text
        this.ctx.fillStyle = textColor;
        this.ctx.fillText(item.displayText, wordX, currentY);
        this.ctx.restore();

        wordX += item.width + spaceWidth;
      }

      currentY += lineHeight;
    }

    this.ctx.restore();
  }

  setupSubtitleListeners() {
    // Sub-tab switching (Captions List vs Styling & Effects)
    const btnList = document.getElementById("sub-tab-btn-list");
    const btnStyle = document.getElementById("sub-tab-btn-style");
    const viewList = document.getElementById("sub-view-list");
    const viewStyle = document.getElementById("sub-view-style");

    btnList?.addEventListener("click", () => {
      this.activeSubtitleSubTab = "list";
      btnList.classList.add("active");
      btnStyle?.classList.remove("active");
      if (viewList) viewList.style.display = "flex";
      if (viewStyle) viewStyle.style.display = "none";
      this.renderSubtitleList();
    });

    btnStyle?.addEventListener("click", () => {
      this.activeSubtitleSubTab = "style";
      btnStyle.classList.add("active");
      btnList?.classList.remove("active");
      if (viewList) viewList.style.display = "none";
      if (viewStyle) viewStyle.style.display = "flex";
      this.renderSubtitleStyleForm();
    });

    // Toolbar actions
    document.getElementById("btn-add-subtitle")?.addEventListener("click", () => this.addSubtitleAtPlayhead());
    document.getElementById("btn-auto-subtitle")?.addEventListener("click", () => this.showAutoCaptionModal());
    document.getElementById("btn-import-srt")?.addEventListener("click", () => this.importSrt());
    document.getElementById("btn-export-srt")?.addEventListener("click", () => this.exportSrt());
    document.getElementById("btn-clear-subtitles")?.addEventListener("click", () => this.clearAllSubtitles());

    // Search filter
    const searchInput = document.getElementById("sub-search-input") as HTMLInputElement;
    searchInput?.addEventListener("input", () => this.renderSubtitleList());

    // Auto-caption modal
    document.getElementById("auto-caption-close-btn")?.addEventListener("click", () => this.hideAutoCaptionModal());
    document.getElementById("btn-cancel-auto-caption")?.addEventListener("click", () => this.hideAutoCaptionModal());
    document.getElementById("btn-start-auto-caption")?.addEventListener("click", () => this.runAutoCaption());

    // Auto-caption method tabs
    const methodTabs = document.querySelectorAll(".caption-method-tab");
    methodTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        methodTabs.forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        const method = tab.getAttribute("data-method");
        const pStt = document.getElementById("pane-method-stt");
        const pDetect = document.getElementById("pane-method-detect");
        const pAlign = document.getElementById("pane-method-align");
        if (pStt) pStt.style.display = method === "stt" ? "flex" : "none";
        if (pDetect) pDetect.style.display = method === "detect" ? "flex" : "none";
        if (pAlign) pAlign.style.display = method === "align" ? "flex" : "none";
      });
    });

    // Sliders in modal
    const noiseSlider = document.getElementById("noise-threshold-slider") as HTMLInputElement;
    const noiseVal = document.getElementById("noise-threshold-val");
    noiseSlider?.addEventListener("input", () => {
      if (noiseVal) noiseVal.textContent = `${noiseSlider.value} dB`;
    });

    const silenceSlider = document.getElementById("min-silence-slider") as HTMLInputElement;
    const silenceVal = document.getElementById("min-silence-val");
    silenceSlider?.addEventListener("input", () => {
      if (silenceVal) silenceVal.textContent = `${silenceSlider.value} s`;
    });

    const providerSelect = document.getElementById("caption-provider-select") as HTMLSelectElement;
    const apiKeyGroup = document.getElementById("api-key-group");
    const apiKeyInput = document.getElementById("caption-api-key-input") as HTMLInputElement;
    providerSelect?.addEventListener("change", () => {
      const p = providerSelect.value;
      if (apiKeyGroup) {
        apiKeyGroup.style.display = p === "local" || p === "webspeech" ? "none" : "flex";
      }
      if (apiKeyInput) {
        apiKeyInput.value = localStorage.getItem(`axion-caption-api-key-${p}`) || "";
      }
    });
  }

  renderSubtitlesPanel() {
    const badge = document.getElementById("sub-count-badge");
    if (badge) {
      badge.textContent = (this.project?.subtitles?.length || 0).toString();
    }

    if (this.activeSubtitleSubTab === "list") {
      this.renderSubtitleList();
    } else {
      this.renderSubtitleStyleForm();
    }
  }

  renderSubtitleList() {
    const container = document.getElementById("subtitles-list-container");
    if (!container) return;

    const searchInput = document.getElementById("sub-search-input") as HTMLInputElement | null;
    const filterQuery = searchInput?.value.trim().toLowerCase() || "";

    const allSubs = this.project?.subtitles || [];
    const filtered = filterQuery
      ? allSubs.filter((s) => s.text.toLowerCase().includes(filterQuery))
      : allSubs;

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-notice">
          <i class="bi bi-chat-square-quote" style="font-size: 24px; display: block; margin-bottom: 8px; color: var(--text-faint);"></i>
          ${allSubs.length === 0 ? "No subtitles yet. Click '+ Add' or '✨ Auto' to generate." : "No subtitles match your search query."}
        </div>
      `;
      return;
    }

    container.innerHTML = "";

    filtered.forEach((sub) => {
      const card = document.createElement("div");
      card.className = "sub-card";
      if (this.selectedSubtitleId === sub.id) {
        card.classList.add("selected");
      }
      card.dataset.subId = sub.id;

      const originalIndex = allSubs.findIndex((s) => s.id === sub.id);

      card.innerHTML = `
        <div class="sub-card-header">
          <div class="sub-card-timing">
            <span class="sub-index-badge">#${originalIndex + 1}</span>
            <input type="text" class="sub-time-input start" value="${this.formatSubtitleTime(sub.start)}" title="Start time (MM:SS.mmm)" />
            <span class="sub-time-sep">&rarr;</span>
            <input type="text" class="sub-time-input end" value="${this.formatSubtitleTime(sub.end)}" title="End time (MM:SS.mmm)" />
          </div>
          <div class="sub-card-actions">
            <button class="btn-sub-card-action" data-action="jump" title="Jump Playhead Here">
              <i class="bi bi-play-circle"></i>
            </button>
            <button class="btn-sub-card-action" data-action="split" title="Split at Current Playhead">
              <i class="bi bi-scissors"></i>
            </button>
            <button class="btn-sub-card-action" data-action="merge" title="Merge with Next Subtitle">
              <i class="bi bi-arrows-collapse"></i>
            </button>
            <button class="btn-sub-card-action danger" data-action="delete" title="Delete Subtitle">
              <i class="bi bi-trash"></i>
            </button>
          </div>
        </div>
        <textarea class="sub-textarea" rows="2" placeholder="Caption text...">${sub.text}</textarea>
      `;

      // Select on card click
      card.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).tagName === "INPUT" || (e.target as HTMLElement).tagName === "TEXTAREA" || (e.target as HTMLElement).closest("button")) {
          return;
        }
        this.selectedSubtitleId = sub.id;
        this.renderTimeline();
        document.querySelectorAll(".sub-card").forEach((c) => c.classList.remove("selected"));
        card.classList.add("selected");
      });

      // Actions
      card.querySelector('[data-action="jump"]')?.addEventListener("click", () => {
        this.seek(sub.start);
      });

      card.querySelector('[data-action="split"]')?.addEventListener("click", async () => {
        if (this.playhead > sub.start + 0.1 && this.playhead < sub.end - 0.1) {
          await this.splitSubtitle(sub.id, this.playhead);
        } else {
          await this.splitSubtitle(sub.id, (sub.start + sub.end) / 2);
        }
      });

      card.querySelector('[data-action="merge"]')?.addEventListener("click", async () => {
        if (originalIndex < allSubs.length - 1) {
          const nextSub = allSubs[originalIndex + 1];
          await this.mergeSubtitles(sub.id, nextSub.id);
        } else {
          await this.showAlert("Cannot Merge", "This is the last subtitle block. There is no subsequent subtitle to merge with.", "warning");
        }
      });

      card.querySelector('[data-action="delete"]')?.addEventListener("click", async () => {
        await this.deleteSubtitle(sub.id);
      });

      // Timing inputs
      const startInput = card.querySelector(".sub-time-input.start") as HTMLInputElement;
      const endInput = card.querySelector(".sub-time-input.end") as HTMLInputElement;

      const commitTiming = async () => {
        const newStart = this.parseSubtitleTime(startInput.value);
        const newEnd = this.parseSubtitleTime(endInput.value);
        if (newEnd > newStart + 0.1) {
          await this.updateSubtitle(sub.id, newStart, newEnd);
        } else {
          startInput.value = this.formatSubtitleTime(sub.start);
          endInput.value = this.formatSubtitleTime(sub.end);
        }
      };

      startInput.addEventListener("blur", commitTiming);
      startInput.addEventListener("keydown", (ke) => {
        if (ke.key === "Enter") startInput.blur();
      });

      endInput.addEventListener("blur", commitTiming);
      endInput.addEventListener("keydown", (ke) => {
        if (ke.key === "Enter") endInput.blur();
      });

      // Textarea live editing
      const textarea = card.querySelector(".sub-textarea") as HTMLTextAreaElement;
      textarea.addEventListener("input", () => {
        sub.text = textarea.value;
        this.renderCurrentFrame(false);
      });

      textarea.addEventListener("blur", async () => {
        await this.updateSubtitle(sub.id, undefined, undefined, textarea.value);
      });

      container.appendChild(card);
    });
  }

  renderSubtitleStyleForm() {
    const container = document.getElementById("sub-style-content");
    if (!container) return;

    const style = this.project?.subtitle_style || this.getDefaultSubtitleStyle();

    const presets = [
      { id: "viral", name: "CapCut Viral", icon: "bi-fire" },
      { id: "cinema", name: "Cinema Classic", icon: "bi-film" },
      { id: "boxed", name: "Boxed News", icon: "bi-square" },
      { id: "neon", name: "Cyber Neon", icon: "bi-lightning-charge" },
      { id: "yellow", name: "Yellow Bold", icon: "bi-stars" },
    ];

    container.innerHTML = `
      <!-- Presets Row -->
      <div>
        <div class="style-section-title"><i class="bi bi-magic"></i> Quick Presets</div>
        <div class="sub-presets-row">
          ${presets
            .map(
              (p) => `
            <button class="preset-chip ${this.activeSubtitlePreset === p.id ? "active" : ""}" data-preset-id="${p.id}">
              <i class="bi ${p.icon}"></i> ${p.name}
            </button>
          `
            )
            .join("")}
        </div>
      </div>

      <!-- Typography -->
      <div>
        <div class="style-section-title"><i class="bi bi-type"></i> Typography</div>
        <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">
          <div class="style-row">
            <span class="style-label">Font Family</span>
            <select class="form-select" id="sub-style-font-family" style="width: 170px;">
              <option value="Montserrat, system-ui, sans-serif" ${style.font_family.includes("Montserrat") ? "selected" : ""}>Montserrat</option>
              <option value="Inter, system-ui, sans-serif" ${style.font_family.includes("Inter") ? "selected" : ""}>Inter (System)</option>
              <option value="Arial, Helvetica, sans-serif" ${style.font_family.includes("Arial") ? "selected" : ""}>Arial Clean</option>
              <option value="Impact, system-ui, sans-serif" ${style.font_family.includes("Impact") ? "selected" : ""}>Impact Heavy</option>
              <option value="Georgia, serif" ${style.font_family.includes("Georgia") ? "selected" : ""}>Georgia Serif</option>
              <option value="'Courier New', monospace" ${style.font_family.includes("Courier") ? "selected" : ""}>Courier Typewriter</option>
            </select>
          </div>
          <div class="style-row">
            <span class="style-label">Font Size</span>
            <div class="style-control-group">
              <input type="range" id="sub-style-font-size-slider" min="18" max="96" value="${style.font_size || 42}" class="form-range" style="width: 110px;" />
              <input type="text" id="sub-style-font-size-input" class="style-input-sm" value="${style.font_size || 42}px" />
            </div>
          </div>
          <div class="style-row">
            <span class="style-label">Weight & Case</span>
            <div class="style-control-group">
              <button class="style-btn-toggle ${style.font_weight === "800" || style.font_weight === "900" || style.font_weight === "bold" ? "active" : ""}" id="sub-toggle-bold" title="Bold Weight">
                <i class="bi bi-type-bold"></i>
              </button>
              <button class="style-btn-toggle ${style.text_transform === "uppercase" ? "active" : ""}" id="sub-toggle-uppercase" title="Uppercase (CAPS)">
                AA
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Colors & Stroke -->
      <div>
        <div class="style-section-title"><i class="bi bi-brush"></i> Text Color & Outline</div>
        <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">
          <div class="style-row">
            <span class="style-label">Main Text Color</span>
            <div class="style-control-group">
              <input type="color" id="sub-color-picker" class="style-color-picker" value="${style.color || "#ffffff"}" />
              <input type="text" id="sub-color-text" class="style-input-sm" style="width: 70px;" value="${style.color || "#ffffff"}" />
            </div>
          </div>
          <div class="style-row">
            <span class="style-label">Outline / Border</span>
            <div class="style-control-group">
              <label class="checkbox-label" style="font-size: 11px;">
                <input type="checkbox" id="sub-stroke-enabled" ${style.stroke_enabled ? "checked" : ""} />
                <span>Enable</span>
              </label>
              <input type="color" id="sub-stroke-color" class="style-color-picker" value="${style.stroke_color || "#000000"}" />
              <input type="number" id="sub-stroke-width" min="1" max="15" class="style-input-sm" value="${style.stroke_width || 4}" title="Stroke width" />
            </div>
          </div>
        </div>
      </div>

      <!-- Background Box & Shadow -->
      <div>
        <div class="style-section-title"><i class="bi bi-bounding-box"></i> Background & Shadow</div>
        <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">
          <div class="style-row">
            <span class="style-label">Background Box</span>
            <div class="style-control-group">
              <label class="checkbox-label" style="font-size: 11px;">
                <input type="checkbox" id="sub-bg-enabled" ${style.bg_enabled ? "checked" : ""} />
                <span>Box</span>
              </label>
              <input type="range" id="sub-bg-pad-slider" min="2" max="24" value="${style.bg_padding || 8}" class="form-range" style="width: 80px;" title="Padding" />
            </div>
          </div>
          <div class="style-row">
            <span class="style-label">Drop Shadow</span>
            <div class="style-control-group">
              <label class="checkbox-label" style="font-size: 11px;">
                <input type="checkbox" id="sub-shadow-enabled" ${style.shadow_enabled ? "checked" : ""} />
                <span>Shadow</span>
              </label>
              <input type="range" id="sub-shadow-blur" min="0" max="20" value="${style.shadow_blur || 4}" class="form-range" style="width: 80px;" title="Shadow Blur" />
            </div>
          </div>
        </div>
      </div>

      <!-- Position & Alignment -->
      <div>
        <div class="style-section-title"><i class="bi bi-layout-text-window"></i> Placement</div>
        <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">
          <div class="style-row">
            <span class="style-label">Vertical Position</span>
            <div class="style-control-group">
              <input type="range" id="sub-pos-y-slider" min="20" max="95" value="${style.position_y || 82}" class="form-range" style="width: 110px;" />
              <span id="sub-pos-y-val" style="font-size: 11px; width: 35px; text-align: right;">${style.position_y || 82}%</span>
            </div>
          </div>
          <div class="style-row">
            <span class="style-label">Alignment</span>
            <div class="style-control-group">
              <button class="style-btn-toggle ${style.align === "left" ? "active" : ""}" id="sub-align-left" title="Align Left"><i class="bi bi-text-left"></i></button>
              <button class="style-btn-toggle ${style.align === "center" ? "active" : ""}" id="sub-align-center" title="Align Center"><i class="bi bi-text-center"></i></button>
              <button class="style-btn-toggle ${style.align === "right" ? "active" : ""}" id="sub-align-right" title="Align Right"><i class="bi bi-text-right"></i></button>
            </div>
          </div>
        </div>
      </div>

      <!-- Karaoke Dynamic Highlighting -->
      <div>
        <div class="style-section-title"><i class="bi bi-mic-fill" style="color: #fbbf24;"></i> Spoken Word Karaoke Highlight</div>
        <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px;">
          <div class="style-row">
            <span class="style-label">Word-by-Word Highlight</span>
            <label class="checkbox-label">
              <input type="checkbox" id="sub-highlight-enabled" ${style.highlight_enabled ? "checked" : ""} />
              <span>Active</span>
            </label>
          </div>
          <div class="style-row">
            <span class="style-label">Spoken Word Color</span>
            <div class="style-control-group">
              <input type="color" id="sub-highlight-color-picker" class="style-color-picker" value="${style.highlight_color || "#fbbf24"}" />
              <input type="text" id="sub-highlight-color-text" class="style-input-sm" style="width: 70px;" value="${style.highlight_color || "#fbbf24"}" />
            </div>
          </div>
          <div class="style-row">
            <span class="style-label">Highlight Animation</span>
            <select class="form-select" id="sub-highlight-style-select" style="width: 140px;">
              <option value="scale" ${style.highlight_style === "scale" ? "selected" : ""}>CapCut Pop / Punch</option>
              <option value="color" ${style.highlight_style === "color" ? "selected" : ""}>Color Shift Only</option>
            </select>
          </div>
        </div>
      </div>
    `;

    // Presets click listeners
    container.querySelectorAll(".preset-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const presetId = btn.getAttribute("data-preset-id");
        if (presetId) this.applySubtitlePreset(presetId);
      });
    });

    // Helper to commit changes
    const commitStyle = async () => {
      this.renderCurrentFrame(false);
      try {
        await invoke("update_subtitle_style", { style: this.project?.subtitle_style });
      } catch (err) {
        console.error("Failed to save subtitle style:", err);
      }
    };

    // Wiring inputs
    const fontFamilySelect = document.getElementById("sub-style-font-family") as HTMLSelectElement;
    fontFamilySelect?.addEventListener("change", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.font_family = fontFamilySelect.value;
      commitStyle();
    });

    const fontSizeSlider = document.getElementById("sub-style-font-size-slider") as HTMLInputElement;
    const fontSizeInput = document.getElementById("sub-style-font-size-input") as HTMLInputElement;
    fontSizeSlider?.addEventListener("input", () => {
      const val = parseInt(fontSizeSlider.value, 10);
      fontSizeInput.value = `${val}px`;
      if (this.project?.subtitle_style) this.project.subtitle_style.font_size = val;
      commitStyle();
    });

    const btnBold = document.getElementById("sub-toggle-bold");
    btnBold?.addEventListener("click", () => {
      if (!this.project?.subtitle_style) return;
      const isBold = this.project.subtitle_style.font_weight === "800" || this.project.subtitle_style.font_weight === "bold";
      this.project.subtitle_style.font_weight = isBold ? "400" : "800";
      btnBold.classList.toggle("active", !isBold);
      commitStyle();
    });

    const btnUpper = document.getElementById("sub-toggle-uppercase");
    btnUpper?.addEventListener("click", () => {
      if (!this.project?.subtitle_style) return;
      const isUpper = this.project.subtitle_style.text_transform === "uppercase";
      this.project.subtitle_style.text_transform = isUpper ? "none" : "uppercase";
      btnUpper.classList.toggle("active", !isUpper);
      commitStyle();
    });

    const colorPicker = document.getElementById("sub-color-picker") as HTMLInputElement;
    const colorText = document.getElementById("sub-color-text") as HTMLInputElement;
    colorPicker?.addEventListener("input", () => {
      colorText.value = colorPicker.value;
      if (this.project?.subtitle_style) this.project.subtitle_style.color = colorPicker.value;
      commitStyle();
    });

    const strokeCheck = document.getElementById("sub-stroke-enabled") as HTMLInputElement;
    strokeCheck?.addEventListener("change", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.stroke_enabled = strokeCheck.checked;
      commitStyle();
    });

    const strokeColor = document.getElementById("sub-stroke-color") as HTMLInputElement;
    strokeColor?.addEventListener("input", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.stroke_color = strokeColor.value;
      commitStyle();
    });

    const strokeWidth = document.getElementById("sub-stroke-width") as HTMLInputElement;
    strokeWidth?.addEventListener("input", () => {
      const val = Math.max(1, parseInt(strokeWidth.value, 10) || 1);
      if (this.project?.subtitle_style) this.project.subtitle_style.stroke_width = val;
      commitStyle();
    });

    const bgCheck = document.getElementById("sub-bg-enabled") as HTMLInputElement;
    bgCheck?.addEventListener("change", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.bg_enabled = bgCheck.checked;
      commitStyle();
    });

    const bgPad = document.getElementById("sub-bg-pad-slider") as HTMLInputElement;
    bgPad?.addEventListener("input", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.bg_padding = parseInt(bgPad.value, 10);
      commitStyle();
    });

    const shadowCheck = document.getElementById("sub-shadow-enabled") as HTMLInputElement;
    shadowCheck?.addEventListener("change", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.shadow_enabled = shadowCheck.checked;
      commitStyle();
    });

    const shadowBlur = document.getElementById("sub-shadow-blur") as HTMLInputElement;
    shadowBlur?.addEventListener("input", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.shadow_blur = parseInt(shadowBlur.value, 10);
      commitStyle();
    });

    const posYSlider = document.getElementById("sub-pos-y-slider") as HTMLInputElement;
    const posYVal = document.getElementById("sub-pos-y-val");
    posYSlider?.addEventListener("input", () => {
      const val = parseInt(posYSlider.value, 10);
      if (posYVal) posYVal.textContent = `${val}%`;
      if (this.project?.subtitle_style) this.project.subtitle_style.position_y = val;
      commitStyle();
    });

    const alignBtns = [
      { id: "sub-align-left", val: "left" },
      { id: "sub-align-center", val: "center" },
      { id: "sub-align-right", val: "right" },
    ];
    alignBtns.forEach((ab) => {
      document.getElementById(ab.id)?.addEventListener("click", () => {
        if (this.project?.subtitle_style) this.project.subtitle_style.align = ab.val;
        alignBtns.forEach((other) => {
          document.getElementById(other.id)?.classList.toggle("active", other.val === ab.val);
        });
        commitStyle();
      });
    });

    const hlCheck = document.getElementById("sub-highlight-enabled") as HTMLInputElement;
    hlCheck?.addEventListener("change", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.highlight_enabled = hlCheck.checked;
      commitStyle();
    });

    const hlColorPicker = document.getElementById("sub-highlight-color-picker") as HTMLInputElement;
    const hlColorText = document.getElementById("sub-highlight-color-text") as HTMLInputElement;
    hlColorPicker?.addEventListener("input", () => {
      hlColorText.value = hlColorPicker.value;
      if (this.project?.subtitle_style) this.project.subtitle_style.highlight_color = hlColorPicker.value;
      commitStyle();
    });

    const hlSelect = document.getElementById("sub-highlight-style-select") as HTMLSelectElement;
    hlSelect?.addEventListener("change", () => {
      if (this.project?.subtitle_style) this.project.subtitle_style.highlight_style = hlSelect.value;
      commitStyle();
    });
  }

  async applySubtitlePreset(presetId: string) {
    this.activeSubtitlePreset = presetId;
    if (!this.project) return;
    if (!this.project.subtitle_style) {
      this.project.subtitle_style = this.getDefaultSubtitleStyle();
    }
    const s = this.project.subtitle_style;

    if (presetId === "viral") {
      s.font_family = "Montserrat, system-ui, sans-serif";
      s.font_size = 46;
      s.font_weight = "800";
      s.text_transform = "uppercase";
      s.color = "#ffffff";
      s.stroke_enabled = true;
      s.stroke_color = "#000000";
      s.stroke_width = 4;
      s.bg_enabled = false;
      s.shadow_enabled = true;
      s.shadow_color = "rgba(0, 0, 0, 0.9)";
      s.shadow_blur = 4;
      s.position_y = 82;
      s.align = "center";
      s.highlight_enabled = true;
      s.highlight_color = "#fbbf24";
      s.highlight_bg = "rgba(251, 191, 36, 0.3)";
      s.highlight_style = "scale";
    } else if (presetId === "cinema") {
      s.font_family = "Georgia, serif";
      s.font_size = 36;
      s.font_weight = "400";
      s.text_transform = "none";
      s.color = "#fef08a";
      s.stroke_enabled = false;
      s.bg_enabled = false;
      s.shadow_enabled = true;
      s.shadow_color = "rgba(0, 0, 0, 0.85)";
      s.shadow_blur = 6;
      s.position_y = 88;
      s.align = "center";
      s.highlight_enabled = false;
    } else if (presetId === "boxed") {
      s.font_family = "Arial, Helvetica, sans-serif";
      s.font_size = 38;
      s.font_weight = "700";
      s.text_transform = "none";
      s.color = "#ffffff";
      s.stroke_enabled = false;
      s.bg_enabled = true;
      s.bg_color = "rgba(15, 23, 42, 0.85)";
      s.bg_padding = 12;
      s.bg_radius = 6;
      s.shadow_enabled = false;
      s.position_y = 84;
      s.align = "center";
      s.highlight_enabled = true;
      s.highlight_color = "#38bdf8";
      s.highlight_bg = "rgba(56, 189, 248, 0.25)";
      s.highlight_style = "color";
    } else if (presetId === "neon") {
      s.font_family = "Impact, system-ui, sans-serif";
      s.font_size = 48;
      s.font_weight = "900";
      s.text_transform = "uppercase";
      s.color = "#38bdf8";
      s.stroke_enabled = true;
      s.stroke_color = "#0369a1";
      s.stroke_width = 5;
      s.bg_enabled = false;
      s.shadow_enabled = true;
      s.shadow_color = "#38bdf8";
      s.shadow_blur = 16;
      s.position_y = 80;
      s.align = "center";
      s.highlight_enabled = true;
      s.highlight_color = "#f43f5e";
      s.highlight_bg = "rgba(244, 63, 94, 0.3)";
      s.highlight_style = "scale";
    } else if (presetId === "yellow") {
      s.font_family = "Inter, system-ui, sans-serif";
      s.font_size = 44;
      s.font_weight = "800";
      s.text_transform = "uppercase";
      s.color = "#facc15";
      s.stroke_enabled = true;
      s.stroke_color = "#000000";
      s.stroke_width = 4;
      s.bg_enabled = false;
      s.shadow_enabled = true;
      s.shadow_color = "rgba(0, 0, 0, 0.9)";
      s.shadow_blur = 4;
      s.position_y = 85;
      s.align = "center";
      s.highlight_enabled = true;
      s.highlight_color = "#ffffff";
      s.highlight_bg = "rgba(255, 255, 255, 0.2)";
      s.highlight_style = "scale";
    }

    try {
      await invoke("update_subtitle_style", { style: s });
    } catch (_) {}
    this.renderSubtitleStyleForm();
    this.renderCurrentFrame(false);
  }

  async addSubtitleAtPlayhead() {
    if (!this.project) return;
    const start = Math.max(0, this.playhead);
    const end = start + 2.5;
    try {
      this.project = await invoke<Project>("add_subtitle", {
        start,
        end,
        text: "New Caption",
        words: null,
      });
      const newSub = this.project.subtitles?.find(
        (s) => Math.abs(s.start - start) < 0.05 && Math.abs(s.end - end) < 0.05
      );
      if (newSub) {
        this.selectedSubtitleId = newSub.id;
      }
      this.switchLeftTab("subtitles");
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);

      setTimeout(() => {
        if (newSub) {
          const card = document.querySelector(`.sub-card[data-sub-id="${newSub.id}"] textarea`) as HTMLTextAreaElement | null;
          card?.focus();
          card?.select();
        }
      }, 80);
    } catch (err) {
      await this.showAlert("Add Subtitle Failed", `Could not add subtitle:\n${err}`, "error");
    }
  }

  async updateSubtitle(id: string, start?: number, end?: number, text?: string, words?: SubtitleWord[]) {
    try {
      this.project = await invoke<Project>("update_subtitle", {
        id,
        start,
        end,
        text,
        words,
      });
      this.renderTimeline();
      this.renderCurrentFrame(false);
    } catch (err) {
      console.error("Update subtitle failed:", err);
    }
  }

  async splitSubtitle(id: string, splitTime: number) {
    try {
      this.project = await invoke<Project>("split_subtitle", { id, splitTime });
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);
    } catch (err) {
      await this.showAlert("Split Subtitle Failed", `${err}`, "error");
    }
  }

  async mergeSubtitles(idA: string, idB: string) {
    try {
      this.project = await invoke<Project>("merge_subtitles", { idA, idB });
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);
    } catch (err) {
      await this.showAlert("Merge Subtitles Failed", `${err}`, "error");
    }
  }

  async deleteSubtitle(id: string) {
    try {
      if (this.selectedSubtitleId === id) this.selectedSubtitleId = null;
      this.project = await invoke<Project>("delete_subtitle", { id });
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);
    } catch (err) {
      console.error("Delete subtitle failed:", err);
    }
  }

  async clearAllSubtitles() {
    if (!this.project || !this.project.subtitles || this.project.subtitles.length === 0) return;
    const ok = await this.showConfirm(
      "Clear All Subtitles?",
      "Are you sure you want to delete all subtitles in this project? This action cannot be undone.",
      "Clear All",
      true,
      "warning"
    );
    if (!ok) return;

    try {
      this.selectedSubtitleId = null;
      this.project = await invoke<Project>("clear_subtitles");
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);
    } catch (err) {
      console.error("Clear subtitles failed:", err);
    }
  }

  async importSrt() {
    try {
      this.project = await invoke<Project>("import_srt_file");
      this.switchLeftTab("subtitles");
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);
      await this.showAlert(
        "Subtitles Imported",
        `Successfully loaded ${this.project.subtitles?.length || 0} subtitle items into sequence.`,
        "info"
      );
    } catch (err) {
      await this.showAlert("Import Failed", `${err}`, "error");
    }
  }

  async exportSrt() {
    if (!this.project || !this.project.subtitles || this.project.subtitles.length === 0) {
      await this.showAlert("No Subtitles", "The project has no subtitles to export.", "warning");
      return;
    }

    try {
      const savedPath = await invoke<string>("export_subtitles_file", { format: "srt" });
      await this.showAlert("Export Successful", `Subtitles exported successfully to:\n${savedPath}`, "info");
    } catch (err) {
      if (!String(err).includes("cancelled")) {
        await this.showAlert("Export Failed", `${err}`, "error");
      }
    }
  }

  initSubtitleDrag(e: MouseEvent, sub: SubtitleItem) {
    const startX = e.clientX;
    const origStart = sub.start;
    const duration = sub.end - sub.start;

    const onMouseMove = (moveEv: MouseEvent) => {
      const deltaX = moveEv.clientX - startX;
      let newStart = Math.max(0, origStart + deltaX / this.pixelsPerSecond);

      if (this.isSnapping) {
        newStart = this.applyBidirectionalSnapping(newStart, duration, new Set([sub.id]));
      }

      sub.start = newStart;
      sub.end = newStart + duration;
      this.renderTimeline();
    };

    const onMouseUp = async () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      try {
        await invoke("update_subtitle", {
          id: sub.id,
          start: sub.start,
          end: sub.end,
        });
        await this.fetchProject();
        this.renderSubtitlesPanel();
      } catch (err) {
        console.error("Subtitle drag failed:", err);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  initSubtitleTrimDrag(e: MouseEvent, sub: SubtitleItem, handle: "start" | "end") {
    const startX = e.clientX;
    const origStart = sub.start;
    const origEnd = sub.end;

    const onMouseMove = (moveEv: MouseEvent) => {
      const deltaX = moveEv.clientX - startX;
      const deltaSec = deltaX / this.pixelsPerSecond;

      if (handle === "start") {
        let newStart = origStart + deltaSec;
        if (this.isSnapping) {
          const thresholdSec = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets(new Set([sub.id]));
          let minDiff = thresholdSec;
          for (const tgt of targets) {
            const diff = Math.abs(newStart - tgt);
            if (diff < minDiff) {
              minDiff = diff;
              newStart = tgt;
            }
          }
        }
        newStart = Math.max(0, Math.min(newStart, origEnd - 0.15));
        sub.start = newStart;
      } else {
        let newEnd = origEnd + deltaSec;
        if (this.isSnapping) {
          const thresholdSec = 10 / this.pixelsPerSecond;
          const targets = this.collectSnapTargets(new Set([sub.id]));
          let minDiff = thresholdSec;
          for (const tgt of targets) {
            const diff = Math.abs(newEnd - tgt);
            if (diff < minDiff) {
              minDiff = diff;
              newEnd = tgt;
            }
          }
        }
        newEnd = Math.max(origStart + 0.15, newEnd);
        sub.end = newEnd;
      }

      this.renderTimeline();
    };

    const onMouseUp = async () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      try {
        await invoke("update_subtitle", {
          id: sub.id,
          start: sub.start,
          end: sub.end,
        });
        await this.fetchProject();
        this.renderSubtitlesPanel();
      } catch (err) {
        console.error("Subtitle trim failed:", err);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  showAutoCaptionModal() {
    const modal = document.getElementById("auto-caption-modal");
    if (!modal) return;
    modal.style.display = "flex";

    const savedGroqKey = localStorage.getItem("axion-caption-api-key-groq") || "";
    const savedOpenAiKey = localStorage.getItem("axion-caption-api-key-openai") || "";
    const providerSelect = document.getElementById("caption-provider-select") as HTMLSelectElement;
    const apiKeyInput = document.getElementById("caption-api-key-input") as HTMLInputElement;

    if (providerSelect && apiKeyInput) {
      apiKeyInput.value = providerSelect.value === "groq" ? savedGroqKey : savedOpenAiKey;
    }

    const progressWrap = document.getElementById("caption-progress-wrap");
    if (progressWrap) progressWrap.style.display = "none";
  }

  hideAutoCaptionModal() {
    const modal = document.getElementById("auto-caption-modal");
    if (modal) modal.style.display = "none";
  }

  async runAutoCaption() {
    const modal = document.getElementById("auto-caption-modal");
    const progressWrap = document.getElementById("caption-progress-wrap");
    const progressFill = document.getElementById("caption-progress-fill") as HTMLElement;
    const statusText = document.getElementById("caption-status-text");

    const updateProgress = (pct: number, text: string) => {
      if (progressWrap) progressWrap.style.display = "flex";
      if (progressFill) progressFill.style.width = `${pct}%`;
      if (statusText) statusText.textContent = text;
    };

    // Determine active method tab
    const activeTabBtn = modal?.querySelector(".caption-method-tab.active") as HTMLElement | null;
    const method = activeTabBtn?.getAttribute("data-method") || "stt";

    const rangeSelect = document.getElementById("caption-range-select") as HTMLSelectElement;
    let rangeIn: number | null = null;
    let rangeOut: number | null = null;
    if (rangeSelect && rangeSelect.value === "inout" && this.markIn !== null && this.markOut !== null) {
      rangeIn = this.markIn;
      rangeOut = this.markOut;
    }

    try {
      updateProgress(15, "Extracting audio from timeline tracks...");
      const wavPath = await invoke<string>("extract_timeline_audio_for_transcription", {
        rangeIn,
        rangeOut,
      });

      const baseOffset = rangeIn !== null ? rangeIn : 0;

      if (method === "detect") {
        // Method 2: Offline Silence Slicing
        updateProgress(50, "Analyzing audio pauses and cadence with FFmpeg...");
        const noiseSlider = document.getElementById("noise-threshold-slider") as HTMLInputElement;
        const silenceSlider = document.getElementById("min-silence-slider") as HTMLInputElement;
        const noiseDb = parseFloat(noiseSlider?.value || "-30");
        const silenceMinDur = parseFloat(silenceSlider?.value || "0.35");

        const segments = await invoke<SubtitleItem[]>("detect_speech_segments", {
          audioPath: wavPath,
          noiseDb,
          silenceMinDur,
        });

        if (segments.length === 0) {
          updateProgress(100, "Complete!");
          this.hideAutoCaptionModal();
          await this.showAlert("No Speech Detected", "No audible speech segments were found with current threshold.", "warning");
          return;
        }

        const adjusted = segments.map((s, idx) => ({
          ...s,
          start: s.start + baseOffset,
          end: s.end + baseOffset,
          text: `[Caption ${idx + 1}]`,
        }));

        updateProgress(90, "Applying subtitle tracks...");
        this.project = await invoke<Project>("set_subtitles", { subtitles: adjusted });
      } else if (method === "align") {
        // Method 3: Script Alignment
        updateProgress(40, "Detecting phrase cadences in audio...");
        const scriptInput = document.getElementById("caption-script-input") as HTMLTextAreaElement;
        const rawScript = scriptInput?.value || "";
        const lines = rawScript
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0);

        if (lines.length === 0) {
          throw new Error("Please enter or paste your script or lyrics into the text box.");
        }

        const segments = await invoke<SubtitleItem[]>("detect_speech_segments", {
          audioPath: wavPath,
          noiseDb: -30,
          silenceMinDur: 0.3,
        });

        const timelineDur = this.getTimelineMaxTime();
        const finalSubs: SubtitleItem[] = [];

        if (segments.length >= lines.length && segments.length > 0) {
          for (let i = 0; i < lines.length; i++) {
            const seg = segments[i];
            const segDur = seg.end - seg.start;
            const words = lines[i].split(/\s+/);
            const wDur = segDur / Math.max(1, words.length);
            finalSubs.push({
              id: `sub_${Date.now()}_${i}`,
              start: seg.start + baseOffset,
              end: seg.end + baseOffset,
              text: lines[i],
              words: words.map((w, wIdx) => ({
                word: w,
                start: seg.start + baseOffset + wIdx * wDur,
                end: seg.start + baseOffset + (wIdx + 1) * wDur,
              })),
            });
          }
        } else {
          // Distribute lines across total duration
          const totalDur = Math.max(1.0, timelineDur);
          const perLine = totalDur / lines.length;
          for (let i = 0; i < lines.length; i++) {
            const sStart = baseOffset + i * perLine;
            const sEnd = sStart + perLine * 0.95;
            const words = lines[i].split(/\s+/);
            const wDur = (sEnd - sStart) / Math.max(1, words.length);
            finalSubs.push({
              id: `sub_${Date.now()}_${i}`,
              start: sStart,
              end: sEnd,
              text: lines[i],
              words: words.map((w, wIdx) => ({
                word: w,
                start: sStart + wIdx * wDur,
                end: sStart + (wIdx + 1) * wDur,
              })),
            });
          }
        }

        updateProgress(90, "Applying aligned captions...");
        this.project = await invoke<Project>("set_subtitles", { subtitles: finalSubs });
      } else {
        // Method 1: AI Speech-to-Text (Groq / OpenAI / Local / WebSpeech)
        const providerSelect = document.getElementById("caption-provider-select") as HTMLSelectElement;
        const provider = providerSelect?.value || "groq";
        const apiKeyInput = document.getElementById("caption-api-key-input") as HTMLInputElement;
        const apiKey = apiKeyInput?.value.trim() || "";
        const langSelect = document.getElementById("caption-lang-select") as HTMLSelectElement;
        const lang = langSelect?.value || "auto";

        if ((provider === "groq" || provider === "openai") && !apiKey) {
          throw new Error(`Please provide an API Key for ${provider === "groq" ? "Groq" : "OpenAI"} Whisper transcription.`);
        }

        if (apiKey) {
          localStorage.setItem(`axion-caption-api-key-${provider}`, apiKey);
        }

        updateProgress(35, "Reading audio stream...");
        const fileResp = await fetch(convertFileSrc(wavPath));
        const audioBlob = await fileResp.blob();

        const formData = new FormData();
        formData.append("file", audioBlob, "audio.wav");
        formData.append("response_format", "verbose_json");
        formData.append("timestamp_granularities[]", "word");
        formData.append("timestamp_granularities[]", "segment");
        if (lang !== "auto") {
          formData.append("language", lang);
        }

        let endpoint = "https://api.groq.com/openai/v1/audio/transcriptions";
        let model = "whisper-large-v3-turbo";
        let headers: Record<string, string> = {
          Authorization: `Bearer ${apiKey}`,
        };

        if (provider === "openai") {
          endpoint = "https://api.openai.com/v1/audio/transcriptions";
          model = "whisper-1";
        } else if (provider === "local") {
          endpoint = "http://localhost:8080/v1/audio/transcriptions";
          headers = {};
          model = "whisper";
        }

        formData.append("model", model);

        updateProgress(60, `Transcribing speech with ${provider === "groq" ? "Groq Lightning Whisper" : provider}...`);
        const resp = await fetch(endpoint, {
          method: "POST",
          headers,
          body: formData,
        });

        if (!resp.ok) {
          const errText = await resp.text();
          throw new Error(`API error (${resp.status}): ${errText}`);
        }

        const data = await resp.json();
        const segments: any[] = data.segments || [];
        const wordsList: any[] = data.words || [];

        const newSubs: SubtitleItem[] = [];

        if (segments.length > 0) {
          for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            const segStart = baseOffset + (seg.start || 0);
            const segEnd = baseOffset + (seg.end || segStart + 2.0);
            const text = (seg.text || "").trim();

            const segWords: SubtitleWord[] = (seg.words || [])
              .filter((w: any) => w && w.word)
              .map((w: any) => ({
                word: (w.word || "").trim(),
                start: baseOffset + (w.start ?? segStart),
                end: baseOffset + (w.end ?? segEnd),
              }));

            newSubs.push({
              id: `sub_${Date.now()}_${i}`,
              start: segStart,
              end: segEnd,
              text,
              words: segWords.length > 0 ? segWords : undefined,
            });
          }
        } else if (wordsList.length > 0) {
          // Group words in chunks of 6 words
          const chunkSize = 6;
          for (let i = 0; i < wordsList.length; i += chunkSize) {
            const slice = wordsList.slice(i, i + chunkSize);
            const sStart = baseOffset + (slice[0].start || 0);
            const sEnd = baseOffset + (slice[slice.length - 1].end || sStart + 2.0);
            const text = slice.map((w: any) => w.word || "").join(" ").trim();
            const segWords: SubtitleWord[] = slice.map((w: any) => ({
              word: (w.word || "").trim(),
              start: baseOffset + (w.start || sStart),
              end: baseOffset + (w.end || sEnd),
            }));

            newSubs.push({
              id: `sub_${Date.now()}_${i}`,
              start: sStart,
              end: sEnd,
              text,
              words: segWords,
            });
          }
        } else if (data.text) {
          newSubs.push({
            id: `sub_${Date.now()}_0`,
            start: baseOffset,
            end: baseOffset + Math.max(3.0, (data.duration || 5.0)),
            text: data.text.trim(),
          });
        }

        updateProgress(90, "Applying subtitles to project...");
        this.project = await invoke<Project>("set_subtitles", { subtitles: newSubs });
      }

      updateProgress(100, "Done!");
      this.hideAutoCaptionModal();
      this.switchLeftTab("subtitles");
      this.renderTimeline();
      this.renderSubtitlesPanel();
      this.renderCurrentFrame(false);

      await this.showAlert(
        "Auto Captions Generated",
        `Successfully created ${this.project.subtitles?.length || 0} caption segments!`,
        "success"
      );
    } catch (err) {
      if (progressWrap) progressWrap.style.display = "none";
      await this.showAlert("Auto-Captioning Failed", `${err}`, "error");
    }
  }

  formatSubtitleTime(sec: number): string {
    const totalMs = Math.round(Math.max(0, sec) * 1000);
    const m = Math.floor(totalMs / 60000);
    const s = Math.floor((totalMs % 60000) / 1000);
    const ms = totalMs % 1000;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}.${ms.toString().padStart(3, "0")}`;
  }

  parseSubtitleTime(str: string): number {
    const trimmed = str.trim();
    if (!trimmed) return 0;
    if (trimmed.includes(":")) {
      const parts = trimmed.split(":");
      if (parts.length === 2) {
        const m = parseFloat(parts[0]) || 0;
        const s = parseFloat(parts[1]) || 0;
        return m * 60 + s;
      } else if (parts.length === 3) {
        const h = parseFloat(parts[0]) || 0;
        const m = parseFloat(parts[1]) || 0;
        const s = parseFloat(parts[2]) || 0;
        return h * 3600 + m * 60 + s;
      }
    }
    return Math.max(0, parseFloat(trimmed) || 0);
  }

  getTimelineMaxTime(): number {
    if (!this.project) return 0;
    let maxTime = 0;
    const allTracks = [...this.project.timeline.video_tracks, ...this.project.timeline.audio_tracks];
    for (const track of allTracks) {
      for (const clip of track.clips) {
        if (clip.timeline_out > maxTime) maxTime = clip.timeline_out;
      }
    }
    if (this.project.subtitles) {
      for (const s of this.project.subtitles) {
        if (s.end > maxTime) maxTime = s.end;
      }
    }
    return maxTime;
  }
}

// Bootstrap application on DOM load
window.addEventListener("DOMContentLoaded", () => {
  const app = new VideoEditorApp();
  app.init();
});
