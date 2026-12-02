import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  DEFAULT_AI_SETTINGS,
  selectedChatKey,
  sendChatCompletion,
} from "../services/aiService";
import { playError, playSuccess } from "../services/sfxService";
import type {
  AiSettings,
  ActivityItem,
  AppShortcut,
  ChatProvider,
  ChatMessage,
  ClipboardEntry,
  DownloadEvent,
  DownloadFormat,
  DownloadJob,
  HudPreferences,
  MediaFile,
  ModuleId,
  QuickNote,
  SavedPage,
  SystemStats,
} from "../types";
import { DEFAULT_HUD_PREFERENCES } from "../types";

interface HudStore {
  activeModule: ModuleId;
  setActiveModule: (module: ModuleId) => void;
  theaterMode: boolean;
  setTheaterMode: (enabled: boolean) => void;
  hudPreferences: HudPreferences;
  updateHudPreferences: (updates: Partial<HudPreferences>) => void;
  aiSettings: AiSettings;
  updateAiSettings: (updates: Partial<AiSettings>) => void;
  saveAiSettings: () => void;
  chatReady: boolean;
  messages: ChatMessage[];
  sendPrompt: (prompt: string) => Promise<void>;
  aiBusy: boolean;
  aiMode: "chat" | "image";
  setAiMode: (mode: "chat" | "image") => void;
  downloads: DownloadJob[];
  downloadFormat: DownloadFormat;
  setDownloadFormat: (format: DownloadFormat) => void;
  downloadDestination: string;
  setDownloadDestination: (destination: string) => void;
  startDownload: (url: string, format?: DownloadFormat) => Promise<boolean>;
  cancelDownload: (id: string) => Promise<void>;
  shortcuts: AppShortcut[];
  refreshShortcuts: () => Promise<void>;
  saveShortcut: (shortcut: AppShortcut) => Promise<void>;
  deleteShortcut: (id: string) => Promise<void>;
  mediaFiles: MediaFile[];
  refreshMedia: () => Promise<void>;
  playlist: MediaFile[];
  addToPlaylist: (file: MediaFile) => void;
  removeFromPlaylist: (path: string) => void;
  currentTrack: MediaFile | null;
  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  playTrack: (file: MediaFile) => void;
  clearCurrentTrack: () => void;
  nextTrack: () => void;
  previousTrack: () => void;
  activities: ActivityItem[];
  addActivity: (kind: ActivityItem["kind"], label: string) => void;
  stats: SystemStats | null;
  notice: string;
  setNotice: (notice: string) => void;
  browserAddress: string;
  setBrowserAddress: (address: string) => void;
  browserRequest: number;
  requestBrowserNavigation: (address: string) => void;
  adblockEnabled: boolean;
  setAdblockEnabled: (enabled: boolean) => void;
  adblockBlockedCount: number;
  savedPages: SavedPage[];
  saveBrowserPage: (url: string, title: string) => void;
  removeSavedPage: (id: string) => void;
  notes: QuickNote[];
  addNote: (content: string, title?: string, tags?: string[]) => void;
  updateNote: (note: QuickNote) => void;
  deleteNote: (id: string) => void;
  clipboardHistory: ClipboardEntry[];
  setClipboardPinned: (id: string, pinned: boolean) => void;
  removeClipboardEntry: (id: string) => void;
  clipboardMonitoring: boolean;
  setClipboardMonitoring: (enabled: boolean) => void;
}

const HudStoreContext = createContext<HudStore | null>(null);

function readStorage<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : (JSON.parse(stored) as T);
  } catch {
    return fallback;
  }
}

function readString(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function initialAdblockEnabled(): boolean {
  const saved = readStorage<unknown>("hud-adblock-enabled", true);
  return typeof saved === "boolean" ? saved : true;
}

function initialAiSettings(): AiSettings {
  const saved = readStorage<Partial<AiSettings>>("hud-ai-settings", {});
  return {
    ...DEFAULT_AI_SETTINGS,
    chatProvider: saved.chatProvider === "custom" ? "custom" : "openrouter",
    openRouterApiKey: saved.openRouterApiKey ?? DEFAULT_AI_SETTINGS.openRouterApiKey,
    openRouterModel: saved.openRouterModel ?? DEFAULT_AI_SETTINGS.openRouterModel,
    customBaseUrl: saved.customBaseUrl ?? DEFAULT_AI_SETTINGS.customBaseUrl,
    customApiKey: saved.customApiKey ?? DEFAULT_AI_SETTINGS.customApiKey,
    customModel: saved.customModel ?? DEFAULT_AI_SETTINGS.customModel,
  };
}

function initialHudPreferences(): HudPreferences {
  const saved = readStorage<Partial<HudPreferences>>("hud-preferences", {});
  return {
    ...DEFAULT_HUD_PREFERENCES,
    ...saved,
    wallpaperOpacity: clampSetting(saved.wallpaperOpacity, DEFAULT_HUD_PREFERENCES.wallpaperOpacity, 0, 100),
    wallpaperBlur: clampSetting(saved.wallpaperBlur, DEFAULT_HUD_PREFERENCES.wallpaperBlur, 0, 20),
    wallpaperDarken: clampSetting(saved.wallpaperDarken, DEFAULT_HUD_PREFERENCES.wallpaperDarken, 0, 100),
    sfxVolume: clampSetting(saved.sfxVolume, DEFAULT_HUD_PREFERENCES.sfxVolume, 0, 100),
  };
}

function clampSetting(value: number | undefined, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function initialDownloads(): DownloadJob[] {
  return readStorage<DownloadJob[]>("hud-downloads", []).map((job) =>
    job.status === "queued" || job.status === "running"
      ? { ...job, status: "error", message: "Download interrompido ao fechar o HUD//OS." }
      : job,
  );
}

function nextItemId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function HudStoreProvider({ children }: PropsWithChildren) {
  const [activeModule, setActiveModuleState] = useState<ModuleId>("ai");
  const [theaterMode, setTheaterModeState] = useState(false);
  const [hudPreferences, setHudPreferences] = useState<HudPreferences>(initialHudPreferences);
  const [aiSettings, setAiSettings] = useState<AiSettings>(initialAiSettings);
  const [messagesByProvider, setMessagesByProvider] = useState<Record<ChatProvider, ChatMessage[]>>(() => {
    const saved = readStorage<Partial<Record<ChatProvider, ChatMessage[]>>>(
      "hud-chat-history-by-provider",
      {},
    );
    return {
      openrouter: Array.isArray(saved.openrouter) ? saved.openrouter : [],
      custom: Array.isArray(saved.custom) ? saved.custom : [],
    };
  });
  const messages = messagesByProvider[aiSettings.chatProvider] ?? [];
  const setMessages = useCallback((update: (current: ChatMessage[]) => ChatMessage[]) => {
    setMessagesByProvider((current) => ({
      ...current,
      [aiSettings.chatProvider]: update(current[aiSettings.chatProvider] ?? []).slice(-60),
    }));
  }, [aiSettings.chatProvider]);
  const [aiBusy, setAiBusy] = useState(false);
  const aiBusyRef = useRef(false);
  const [aiMode, setAiMode] = useState<"chat" | "image">("chat");
  const [downloads, setDownloads] = useState<DownloadJob[]>(initialDownloads);
  const [downloadFormat, setDownloadFormat] = useState<DownloadFormat>("mp4");
  const [downloadDestination, setDownloadDestination] = useState(() =>
    readString("hud-download-destination", ""),
  );
  const [shortcuts, setShortcuts] = useState<AppShortcut[]>([]);
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [playlist, setPlaylist] = useState<MediaFile[]>(() =>
    readStorage<MediaFile[]>("hud-playlist", []),
  );
  const [currentTrack, setCurrentTrack] = useState<MediaFile | null>(() =>
    readStorage<MediaFile | null>("hud-current-track", null),
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [activities, setActivities] = useState<ActivityItem[]>(() =>
    readStorage<ActivityItem[]>("hud-activities", []),
  );
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [notice, setNotice] = useState("");
  const [browserAddress, setBrowserAddress] = useState(() =>
    readString("hud-browser-address", "https://www.google.com/"),
  );
  const [savedPages, setSavedPages] = useState<SavedPage[]>(() =>
    readStorage<SavedPage[]>("hud-saved-browser-pages", []),
  );
  const [notes, setNotes] = useState<QuickNote[]>(() =>
    readStorage<QuickNote[]>("hud-quick-notes", []),
  );
  const [clipboardHistory, setClipboardHistory] = useState<ClipboardEntry[]>(() =>
    readStorage<ClipboardEntry[]>("hud-clipboard-history", []),
  );
  const [clipboardMonitoring, setClipboardMonitoring] = useState(() =>
    readStorage<boolean>("hud-clipboard-monitor-enabled", false),
  );
  const [browserRequest, setBrowserRequest] = useState(0);
  const [adblockEnabled, setAdblockEnabled] = useState(initialAdblockEnabled);
  const [adblockBlockedCount, setAdblockBlockedCount] = useState(0);
  const pendingEvents = useRef(new Map<string, DownloadEvent>());
  const liveDownloadIds = useRef(new Set<string>());

  const setActiveModule = useCallback((module: ModuleId) => {
    setActiveModuleState(module);
    if (module !== "media") setTheaterModeState(false);
    if (module === "media") {
      void Promise.all([
        invoke("browser_set_visible", { visible: false }),
        invoke("toggle_perchance_webview", { visible: false }),
      ]).catch((error: unknown) => setNotice(`Falha ao ocultar WebViews para o player: ${String(error)}`));
    }
  }, []);

  const setTheaterMode = useCallback((enabled: boolean) => {
    setTheaterModeState(enabled);
    if (enabled) {
      void Promise.all([
        invoke("browser_set_visible", { visible: false }),
        invoke("toggle_perchance_webview", { visible: false }),
      ]).catch((error: unknown) => setNotice(`Falha ao ocultar WebViews para o modo teatro: ${String(error)}`));
    }
  }, []);

  const addActivity = useCallback((kind: ActivityItem["kind"], label: string) => {
    const item = { id: nextItemId(), kind, label, createdAt: Date.now() };
    setActivities((current) => [item, ...current].slice(0, 40));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("hud-chat-history-by-provider", JSON.stringify(messagesByProvider));
    } catch (error) {
      setNotice(`Não foi possível salvar o histórico do chat: ${String(error)}`);
    }
  }, [messagesByProvider]);

  useEffect(() => {
    for (const [key, value] of [
      ["hud-downloads", downloads.slice(0, 50)],
      ["hud-playlist", playlist],
      ["hud-current-track", currentTrack],
      ["hud-activities", activities],
      ["hud-saved-browser-pages", savedPages],
      ["hud-quick-notes", notes],
      ["hud-clipboard-history", clipboardHistory.slice(0, 250)],
    ] as const) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (error) {
        setNotice(`Não foi possível salvar os dados locais: ${String(error)}`);
      }
    }
  }, [activities, clipboardHistory, currentTrack, downloads, notes, playlist, savedPages]);

  useEffect(() => {
    try {
      localStorage.setItem("hud-clipboard-monitor-enabled", JSON.stringify(clipboardMonitoring));
    } catch (error) {
      setNotice(`Falha ao salvar a preferência de clipboard: ${String(error)}`);
    }
    void invoke("set_clipboard_monitor", { enabled: clipboardMonitoring }).catch((error: unknown) => {
      setNotice(`Falha ao atualizar o monitor de clipboard: ${String(error)}`);
      if (clipboardMonitoring) setClipboardMonitoring(false);
    });
  }, [clipboardMonitoring]);

  useEffect(() => {
    let active = true;
    let unlistenItem: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;
    void listen<string>("clipboard-history-item", ({ payload }) => {
      if (!active || !payload.trim()) return;
      setClipboardHistory((current) => {
        if (current[0]?.text === payload) return current;
        const entry: ClipboardEntry = {
          id: nextItemId(),
          text: payload,
          createdAt: Date.now(),
          pinned: false,
        };
        return [entry, ...current].slice(0, 250);
      });
    }).then((stop) => {
      if (active) unlistenItem = stop;
      else stop();
    }).catch((error: unknown) => {
      if (active) setNotice(`Falha ao acompanhar o clipboard: ${String(error)}`);
    });
    void listen<string>("clipboard-monitor-error", ({ payload }) => {
      if (active) setNotice(payload);
    }).then((stop) => {
      if (active) unlistenError = stop;
      else stop();
    }).catch((error: unknown) => {
      if (active) setNotice(`Falha ao acompanhar erros do clipboard: ${String(error)}`);
    });
    return () => {
      active = false;
      unlistenItem?.();
      unlistenError?.();
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("hud-ai-settings", JSON.stringify(aiSettings));
    } catch (error) {
      setNotice(`Falha ao salvar configurações de IA localmente: ${String(error)}`);
    }
  }, [aiSettings]);

  useEffect(() => {
    try {
      localStorage.setItem("hud-preferences", JSON.stringify(hudPreferences));
      localStorage.setItem("hud-sfx-enabled", JSON.stringify(hudPreferences.sfxEnabled));
      localStorage.setItem("hud-sfx-volume", JSON.stringify(hudPreferences.sfxVolume / 100));
    } catch (error) {
      setNotice(`Falha ao salvar preferências de aparência e áudio: ${String(error)}`);
    }
  }, [hudPreferences]);

  useEffect(() => {
    try {
      localStorage.setItem("hud-browser-address", browserAddress);
      localStorage.setItem("hud-download-destination", downloadDestination);
    } catch (error) {
      setNotice(`Falha ao salvar preferências locais: ${String(error)}`);
    }
  }, [browserAddress, downloadDestination]);

  useEffect(() => {
    try {
      localStorage.setItem("hud-adblock-enabled", JSON.stringify(adblockEnabled));
    } catch (error) {
      setNotice(`Falha ao salvar a preferência do AdBlock: ${String(error)}`);
    }
    void invoke("set_adblock_enabled", { enabled: adblockEnabled }).catch((error: unknown) => {
      setNotice(`Falha ao atualizar o AdBlock: ${String(error)}`);
    });
  }, [adblockEnabled]);

  useEffect(() => {
    let active = true;
    const unlisten: Array<() => void> = [];
    void invoke<number>("get_adblock_blocked_count")
      .then((count) => {
        if (active) setAdblockBlockedCount((current) => Math.max(current, count));
      })
      .catch((error: unknown) => {
        if (active) setNotice(`Falha ao consultar o contador do AdBlock: ${String(error)}`);
      });
    void listen<number>("adblock-blocked", ({ payload }) => {
      if (active) setAdblockBlockedCount(payload);
    }).then((stop) => {
      if (active) unlisten.push(stop);
      else stop();
    }).catch((error: unknown) => {
      if (active) setNotice(`Falha ao acompanhar o AdBlock: ${String(error)}`);
    });
    void listen<string>("adblock-warning", ({ payload }) => {
      if (active) setNotice(payload);
    }).then((stop) => {
      if (active) unlisten.push(stop);
      else stop();
    }).catch((error: unknown) => {
      if (active) setNotice(`Falha ao acompanhar as regras do AdBlock: ${String(error)}`);
    });
    return () => {
      active = false;
      unlisten.forEach((stop) => stop());
    };
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<DownloadEvent>("download-progress", ({ payload }) => {
      if (!liveDownloadIds.current.has(payload.id)) {
        pendingEvents.current.set(payload.id, payload);
        return;
      }
      setDownloads((current) => {
        return current.map((job) =>
          job.id === payload.id
            ? {
                ...job,
                percent: payload.percent ?? job.percent,
                status: payload.status,
                message: payload.message,
              }
            : job,
        );
      });
      if (payload.status === "done" || payload.status === "error" || payload.status === "cancelled") {
        liveDownloadIds.current.delete(payload.id);
        addActivity("download", `${payload.status}: ${payload.message}`);
        if (payload.status === "done") playSuccess();
        if (payload.status === "error") playError();
      }
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch((error: unknown) => setNotice(`Falha ao acompanhar downloads: ${String(error)}`));
    return () => {
      active = false;
      unlisten?.();
    };
  }, [addActivity]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<string>("downloader-status", ({ payload }) => setNotice(payload))
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch((error: unknown) => setNotice(`Falha ao acompanhar o instalador do downloader: ${String(error)}`));
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    let focused = true;
    let timer: number | undefined;
    let unlistenFocus: (() => void) | undefined;
    const refresh = () => {
      if (!mounted || document.hidden || !focused) return;
      void invoke<SystemStats>("get_system_stats")
        .then((value) => {
          if (mounted && !document.hidden && focused) setStats(value);
        })
        .catch((error: unknown) => {
          if (mounted && !document.hidden && focused) {
            setNotice(`Falha ao obter telemetria: ${String(error)}`);
          }
        });
    };
    const updatePolling = () => {
      const shouldPoll = !document.hidden && focused;
      if (shouldPoll && timer === undefined) {
        refresh();
        timer = window.setInterval(refresh, 3000);
      } else if (!shouldPoll && timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const appWindow = getCurrentWindow();
    void appWindow.onFocusChanged(({ payload }) => {
      focused = payload;
      updatePolling();
    }).then((stop) => {
      if (mounted) unlistenFocus = stop;
      else stop();
    }).catch((error: unknown) => {
      if (mounted) setNotice(`Falha ao acompanhar o foco da janela: ${String(error)}`);
    });
    document.addEventListener("visibilitychange", updatePolling);
    updatePolling();
    return () => {
      mounted = false;
      unlistenFocus?.();
      document.removeEventListener("visibilitychange", updatePolling);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [setNotice]);

  useEffect(() => {
    void refreshShortcuts();
  }, []);

  const updateAiSettings = useCallback((updates: Partial<AiSettings>) => {
    setAiSettings((current) => ({ ...current, ...updates }));
  }, []);

  const updateHudPreferences = useCallback((updates: Partial<HudPreferences>) => {
    setHudPreferences((current) => ({ ...current, ...updates }));
  }, []);

  const saveAiSettings = useCallback(() => {
    try {
      localStorage.setItem("hud-ai-settings", JSON.stringify(aiSettings));
      setNotice("Configurações de IA salvas localmente.");
    } catch (error) {
      setNotice(`Falha ao salvar as configurações de IA: ${String(error)}`);
    }
  }, [aiSettings]);

  const sendPrompt = useCallback(async (value: string) => {
    const text = value.trim();
    if (!text || aiBusyRef.current) return;
    aiBusyRef.current = true;
    setAiBusy(true);
    const conversation = [
      ...messages.filter((message) => !message.isError && !message.isNotice).slice(-23),
      { role: "user" as const, text },
    ];
    setMessages((current) => [...current, { role: "user", text }]);
    setNotice("");
    try {
      const answer = await sendChatCompletion(conversation, aiSettings);
      setMessages((current) => [
        ...current,
        ...(answer.fallbackFrom && answer.fallbackStatus
          ? [{
              role: "assistant" as const,
              text: `AUTO-FALLBACK: ${answer.fallbackFrom} retornou HTTP ${answer.fallbackStatus}; resposta assumida por ${answer.model}.`,
              isNotice: true,
            }]
          : []),
        { role: "assistant", text: answer.text },
      ]);
      addActivity("ai", text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setMessages((current) => [...current, { role: "assistant", text: message, isError: true }]);
      setNotice(message);
      playError();
    } finally {
      aiBusyRef.current = false;
      setAiBusy(false);
    }
  }, [addActivity, aiSettings, messages]);

  const startDownload = useCallback(async (url: string, format = downloadFormat): Promise<boolean> => {
    const value = url.trim();
    if (!value) return false;
    setNotice("");
    try {
      const id = await invoke<string>("start_download", {
        url: value,
        format,
        destination: downloadDestination || null,
      });
      liveDownloadIds.current.add(id);
      const pending = pendingEvents.current.get(id);
      pendingEvents.current.delete(id);
      const status: DownloadJob["status"] = pending?.status ?? "queued";
      if (pending?.status === "done" || pending?.status === "error" || pending?.status === "cancelled") {
        liveDownloadIds.current.delete(id);
      }
      setDownloads((current) => [{
        id,
        label: value,
        percent: pending?.percent ?? 0,
        status,
        message: pending?.message ?? "Download iniciado.",
        format,
      }, ...current].slice(0, 50));
      addActivity("download", value);
      if (pending && pending.status !== "running") {
        addActivity("download", `${pending.status}: ${pending.message}`);
      }
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      playError();
      return false;
    }
  }, [addActivity, downloadDestination, downloadFormat]);

  const cancelDownload = useCallback(async (id: string) => {
    try {
      await invoke("cancel_download", { id });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const refreshShortcuts = useCallback(async () => {
    try {
      setShortcuts(await invoke<AppShortcut[]>("list_shortcuts"));
    } catch (error) {
      setNotice(`Falha ao carregar atalhos: ${String(error)}`);
    }
  }, []);

  const saveShortcut = useCallback(async (shortcut: AppShortcut) => {
    try {
      setShortcuts(await invoke<AppShortcut[]>("save_shortcut", { shortcut }));
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const deleteShortcut = useCallback(async (id: string) => {
    try {
      setShortcuts(await invoke<AppShortcut[]>("delete_shortcut", { id }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const refreshMedia = useCallback(async () => {
    try {
      setMediaFiles(await invoke<MediaFile[]>("list_media_files"));
    } catch (error) {
      setNotice(`Falha ao listar mídias: ${String(error)}`);
    }
  }, []);

  useEffect(() => {
    void refreshMedia();
  }, [refreshMedia]);

  const addToPlaylist = useCallback((file: MediaFile) => {
    setPlaylist((current) =>
      current.some((item) => item.path === file.path) ? current : [...current, file],
    );
    if (!currentTrack) {
      setCurrentTrack(file);
      setIsPlaying(true);
    }
  }, [currentTrack]);

  const removeFromPlaylist = useCallback((path: string) => {
    setPlaylist((current) => current.filter((file) => file.path !== path));
    if (currentTrack?.path === path) {
      setIsPlaying(false);
      setCurrentTrack(null);
    }
  }, [currentTrack]);

  const playTrack = useCallback((file: MediaFile) => {
    setPlaylist((current) =>
      current.some((item) => item.path === file.path) ? current : [...current, file],
    );
    setCurrentTrack(file);
    setIsPlaying(true);
  }, []);

  const clearCurrentTrack = useCallback(() => {
    setIsPlaying(false);
    setCurrentTrack(null);
    setTheaterModeState(false);
  }, []);

  const changeTrack = useCallback((direction: -1 | 1) => {
    if (!currentTrack || playlist.length < 2) {
      setIsPlaying(false);
      return;
    }
    const currentIndex = playlist.findIndex((file) => file.path === currentTrack.path);
    const nextIndex = (currentIndex + direction + playlist.length) % playlist.length;
    setCurrentTrack(playlist[nextIndex]);
    setIsPlaying(true);
  }, [currentTrack, playlist]);

  const requestBrowserNavigation = useCallback((address: string) => {
    setBrowserAddress(address);
    setBrowserRequest((current) => current + 1);
  }, []);

  const saveBrowserPage = useCallback((url: string, title: string) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      setNotice("Informe um endereço web válido para salvar.");
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      setNotice("Só é possível salvar páginas HTTP ou HTTPS.");
      return;
    }
    if (savedPages.some((page) => page.url === parsed.href)) {
      setNotice("Essa página já está salva.");
      return;
    }
    const label = title.trim().slice(0, 80) || parsed.hostname;
    const page = { id: nextItemId(), title: label, url: parsed.href, createdAt: Date.now() };
    setSavedPages((current) => [page, ...current].slice(0, 40));
    setNotice(`Página salva: ${label}`);
  }, [savedPages]);

  const removeSavedPage = useCallback((id: string) => {
    setSavedPages((current) => current.filter((page) => page.id !== id));
  }, []);

  const addNote = useCallback((content: string, customTitle?: string, tags: string[] = []) => {
    const text = content.trim();
    if (!text) return;
    const title = customTitle?.trim().slice(0, 100)
      || text.split(/\r?\n/, 1)[0].slice(0, 80)
      || "Nota rápida";
    setNotes((current) => [{
      id: nextItemId(),
      title,
      content: text,
      tags: tags.slice(0, 12),
      updatedAt: Date.now(),
    }, ...current]);
  }, []);

  const updateNote = useCallback((note: QuickNote) => {
    setNotes((current) => current.map((item) =>
      item.id === note.id ? { ...note, updatedAt: Date.now() } : item,
    ));
  }, []);

  const deleteNote = useCallback((id: string) => {
    setNotes((current) => current.filter((note) => note.id !== id));
  }, []);

  const setClipboardPinned = useCallback((id: string, pinned: boolean) => {
    setClipboardHistory((current) => current.map((entry) =>
      entry.id === id ? { ...entry, pinned } : entry,
    ));
  }, []);

  const removeClipboardEntry = useCallback((id: string) => {
    setClipboardHistory((current) => current.filter((entry) => entry.id !== id));
  }, []);

  const value = useMemo<HudStore>(() => ({
    activeModule,
    setActiveModule,
    theaterMode,
    setTheaterMode,
    hudPreferences,
    updateHudPreferences,
    aiSettings,
    updateAiSettings,
    saveAiSettings,
    chatReady: Boolean(selectedChatKey(aiSettings)),
    messages,
    sendPrompt,
    aiBusy,
    aiMode,
    setAiMode,
    downloads,
    downloadFormat,
    setDownloadFormat,
    downloadDestination,
    setDownloadDestination,
    startDownload,
    cancelDownload,
    shortcuts,
    refreshShortcuts,
    saveShortcut,
    deleteShortcut,
    mediaFiles,
    refreshMedia,
    playlist,
    addToPlaylist,
    removeFromPlaylist,
    currentTrack,
    isPlaying,
    setIsPlaying,
    playTrack,
    clearCurrentTrack,
    nextTrack: () => changeTrack(1),
    previousTrack: () => changeTrack(-1),
    activities,
    addActivity,
    stats,
    notice,
    setNotice,
    browserAddress,
    setBrowserAddress,
    browserRequest,
    requestBrowserNavigation,
    adblockEnabled,
    setAdblockEnabled,
    adblockBlockedCount,
    savedPages,
    saveBrowserPage,
    removeSavedPage,
    notes,
    addNote,
    updateNote,
    deleteNote,
    clipboardHistory,
    setClipboardPinned,
    removeClipboardEntry,
    clipboardMonitoring,
    setClipboardMonitoring,
  }), [
    activeModule, setActiveModule, theaterMode, setTheaterMode, hudPreferences, updateHudPreferences,
    aiSettings, updateAiSettings, saveAiSettings, messages, sendPrompt, aiBusy,
    aiMode, downloads, downloadFormat,
    downloadDestination, startDownload,
    cancelDownload, shortcuts, refreshShortcuts, saveShortcut, deleteShortcut, mediaFiles,
    refreshMedia, playlist, addToPlaylist, removeFromPlaylist, currentTrack, isPlaying,
    playTrack, clearCurrentTrack, changeTrack, activities, addActivity, stats, notice, browserAddress,
    browserRequest, requestBrowserNavigation, savedPages, saveBrowserPage, removeSavedPage,
    adblockEnabled, setAdblockEnabled, adblockBlockedCount,
    notes, addNote, updateNote, deleteNote, clipboardHistory, setClipboardPinned,
    removeClipboardEntry, clipboardMonitoring,
  ]);

  return (
    <HudStoreContext.Provider value={value}>
      {children}
    </HudStoreContext.Provider>
  );
}

export function useHudStore(): HudStore {
  const store = useContext(HudStoreContext);
  if (!store) throw new Error("useHudStore precisa estar dentro de HudStoreProvider.");
  return store;
}
