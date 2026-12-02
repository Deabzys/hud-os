export type ModuleId =
  | "ai"
  | "downloads"
  | "apps"
  | "media"
  | "web"
  | "processes"
  | "converter"
  | "terminal"
  | "vault"
  | "settings";
export type DownloadFormat = "mp4" | "mp3" | "webm" | "best" | "gallery";
export type DownloadStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  isError?: boolean;
  isNotice?: boolean;
}

export type ChatProvider = "openrouter" | "custom";

export interface AiSettings {
  chatProvider: ChatProvider;
  openRouterApiKey: string;
  openRouterModel: string;
  customBaseUrl: string;
  customApiKey: string;
  customModel: string;
}

export interface HudPreferences {
  accent: string;
  accent2: string;
  background: string;
  panel: string;
  wallpaperPath: string;
  wallpaperUrl: string;
  wallpaperOpacity: number;
  wallpaperBlur: number;
  wallpaperDarken: number;
  quickCss: string;
  quickCssEnabled: boolean;
  sfxEnabled: boolean;
  sfxVolume: number;
}

export const DEFAULT_HUD_PREFERENCES: HudPreferences = {
  accent: "#00ffc8",
  accent2: "#7c3aed",
  background: "#0a0a0f",
  panel: "#111118",
  wallpaperPath: "",
  wallpaperUrl: "",
  wallpaperOpacity: 24,
  wallpaperBlur: 0,
  wallpaperDarken: 45,
  quickCss: "",
  quickCssEnabled: false,
  sfxEnabled: false,
  sfxVolume: 25,
};

export interface SavedPage {
  id: string;
  title: string;
  url: string;
  createdAt: number;
}

export interface MediaLibraryFolder {
  id: string;
  name: string;
  path: string;
  custom: boolean;
  available: boolean;
}

export interface DownloadJob {
  id: string;
  label: string;
  percent: number;
  status: DownloadStatus;
  message: string;
  format: DownloadFormat;
}

export interface DownloadEvent {
  id: string;
  percent: number | null;
  status: Exclude<DownloadStatus, "queued">;
  message: string;
}

export interface SystemStats {
  cpuPercent: number;
  memoryUsed: number;
  memoryTotal: number;
  diskUsed: number;
  diskTotal: number;
}

export interface MediaFile {
  name: string;
  path: string;
  kind: "audio" | "video";
  size: number;
}

export interface AppShortcut {
  id: string;
  name: string;
  icon: string;
  target: string;
}

export interface ActivityItem {
  id: string;
  kind: "app" | "download" | "ai";
  label: string;
  createdAt: number;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WebviewLoadStatus {
  label: string;
  url: string;
  status: "Started" | "Finished";
}

export interface ProcessInfo {
  pid: number;
  name: string;
  memoryMb: number;
  cpuPercent: number;
}

export interface MemoryOptimizationResult {
  beforeFreeMb: number;
  afterFreeMb: number;
  processesCleared: number;
}

export interface ConversionProgress {
  id: string;
  inputPath: string;
  outputPath: string;
  percent: number | null;
  status: "running" | "done" | "error";
  message: string;
}

export interface QuickNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  updatedAt: number;
}

export interface ClipboardEntry {
  id: string;
  text: string;
  createdAt: number;
  pinned: boolean;
}

export interface SavedMacro {
  id: string;
  name: string;
  steps: string[];
  updatedAt: number;
}
