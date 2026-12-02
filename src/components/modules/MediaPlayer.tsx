import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { playClick, playError, playToggle } from "../../services/sfxService";
import { useHudStore } from "../../store/useHudStore";
import { errorMessage, formatBytes } from "../../utils";
import type { MediaLibraryFolder } from "../../types";

export function PersistentPlayer() {
  const {
    currentTrack,
    isPlaying,
    setIsPlaying,
    activeModule,
    setActiveModule,
    nextTrack,
    previousTrack,
    playlist,
    theaterMode,
    setTheaterMode,
    clearCurrentTrack,
    setNotice,
  } = useHudStore();
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<HTMLDivElement>(null);
  const windowFullscreenFallback = useRef(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPictureInPicture, setIsPictureInPicture] = useState(false);

  const mediaElement = currentTrack?.kind === "video" ? videoRef : audioRef;

  useEffect(() => {
    setPosition(0);
    setDuration(0);
    if (windowFullscreenFallback.current) {
      windowFullscreenFallback.current = false;
      void getCurrentWindow().setFullscreen(false).then(() => setIsFullscreen(false)).catch((error: unknown) => {
        setNotice(`Não foi possível sair da tela cheia ao trocar de mídia: ${errorMessage(error)}`);
        playError();
      });
    }
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch((error: unknown) => {
        setNotice(`Não foi possível encerrar o Picture-in-Picture anterior: ${errorMessage(error)}`);
        playError();
      });
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch((error: unknown) => {
        setNotice(`Não foi possível encerrar a tela cheia anterior: ${errorMessage(error)}`);
        playError();
      });
    }
  }, [currentTrack?.path, setNotice]);

  useEffect(() => {
    const video = videoRef.current;
    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement) || windowFullscreenFallback.current;
      setIsFullscreen(active);
      if (!active) setTheaterMode(false);
    };
    const onEnterPip = () => setIsPictureInPicture(true);
    const onLeavePip = () => setIsPictureInPicture(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && windowFullscreenFallback.current) {
        windowFullscreenFallback.current = false;
        void getCurrentWindow().setFullscreen(false)
          .then(() => {
            setIsFullscreen(false);
            setTheaterMode(false);
          })
          .catch((error: unknown) => {
            setNotice(`Não foi possível sair da tela cheia: ${errorMessage(error)}`);
            playError();
          });
      }
    };

    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("keydown", onKeyDown);
    video?.addEventListener("enterpictureinpicture", onEnterPip);
    video?.addEventListener("leavepictureinpicture", onLeavePip);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("keydown", onKeyDown);
      video?.removeEventListener("enterpictureinpicture", onEnterPip);
      video?.removeEventListener("leavepictureinpicture", onLeavePip);
    };
  }, [currentTrack?.path, setNotice, setTheaterMode]);

  useEffect(() => {
    const element = mediaElement.current;
    if (!element) return;
    if (isPlaying) {
      void element.play().catch((error: unknown) => {
        setIsPlaying(false);
        setNotice(`Não foi possível reproduzir a mídia: ${String(error)}`);
      });
    }
    else element.pause();
  }, [currentTrack, isPlaying, mediaElement, setIsPlaying, setNotice]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
    if (videoRef.current) videoRef.current.volume = volume;
  }, [volume, currentTrack]);

  function seek(value: number) {
    const element = mediaElement.current;
    if (element && Number.isFinite(value)) element.currentTime = value;
    setPosition(value);
  }

  function handleEnded() {
    if (playlist.length > 1) nextTrack();
    else setIsPlaying(false);
  }

  async function toggleFullscreen() {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (windowFullscreenFallback.current) {
        windowFullscreenFallback.current = false;
        await getCurrentWindow().setFullscreen(false);
        setIsFullscreen(false);
        setTheaterMode(false);
        return;
      }
      await hideEmbeddedWebviews();
      try {
        await video.requestFullscreen();
      } catch {
        try {
          if (!playerRef.current) throw new Error("O player não está disponível.");
          await playerRef.current.requestFullscreen();
        } catch {
          await getCurrentWindow().setFullscreen(true);
          windowFullscreenFallback.current = true;
          setIsFullscreen(true);
        }
      }
    } catch (error) {
      setNotice(`Não foi possível alternar para tela cheia: ${errorMessage(error)}`);
      playError();
    }
  }

  async function togglePictureInPicture() {
    const video = videoRef.current;
    if (!video || currentTrack?.kind !== "video" || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      setNotice("Carregue um vídeo antes de ativar o Picture-in-Picture.");
      return;
    }
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled && video.requestPictureInPicture) {
        await hideEmbeddedWebviews();
        await video.requestPictureInPicture();
      } else {
        setNotice("Picture-in-Picture não é suportado nesta versão do WebView2.");
      }
    } catch (error) {
      setNotice(`Não foi possível abrir o Picture-in-Picture: ${errorMessage(error)}`);
      playError();
    }
  }

  async function hideEmbeddedWebviews() {
    try {
      await Promise.all([
        invoke("browser_set_visible", { visible: false }),
        invoke("toggle_perchance_webview", { visible: false }),
      ]);
    } catch (error) {
      setNotice(`Falha ao ocultar WebViews antes de exibir o vídeo: ${errorMessage(error)}`);
      playError();
    }
  }

  async function ejectCurrentMedia() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      if (document.fullscreenElement) await document.exitFullscreen();
      if (windowFullscreenFallback.current) {
        await getCurrentWindow().setFullscreen(false);
        windowFullscreenFallback.current = false;
      }
    } catch (error) {
      setNotice(`A mídia será fechada, mas o modo de exibição não foi encerrado: ${errorMessage(error)}`);
      playError();
    }
    [audioRef.current, videoRef.current].forEach((element) => {
      if (!element) return;
      element.pause();
      element.removeAttribute("src");
      element.load();
    });
    setIsFullscreen(false);
    setIsPictureInPicture(false);
    setPosition(0);
    setDuration(0);
    setTheaterMode(false);
    clearCurrentTrack();
    playClick();
  }

  useEffect(() => {
    const requestEject = () => void ejectCurrentMedia();
    window.addEventListener("hud-eject-media", requestEject);
    return () => window.removeEventListener("hud-eject-media", requestEject);
  }, [clearCurrentTrack, setNotice, setTheaterMode]);

  function toggleTheater() {
    if (!theaterMode) setActiveModule("media");
    setTheaterMode(!theaterMode);
    playToggle(!theaterMode);
  }

  if (!currentTrack) return null;

  return (
    <div
      className={`persistent-player ${currentTrack.kind === "video" ? "video-player" : ""}${theaterMode ? " theater-player" : ""}${activeModule === "media" ? " media-active" : ""}${isFullscreen ? " fullscreen-active" : ""}`}
      ref={playerRef}
    >
      <span className="pulse-playing">{currentTrack.kind === "video" ? "▶" : "♫"}</span>
      <span className="playing-name" title={currentTrack.path}>{currentTrack.name}</span>
      {currentTrack.kind === "audio" ? (
        <audio
          ref={audioRef}
          src={convertFileSrc(currentTrack.path)}
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || 0)}
          onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
          onEnded={handleEnded}
          onError={() => setNotice("Não foi possível abrir este arquivo de áudio.")}
        />
      ) : (
        <video
          ref={videoRef}
          src={convertFileSrc(currentTrack.path)}
          playsInline
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || 0)}
          onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
          onEnded={handleEnded}
          onError={() => setNotice("Não foi possível abrir este arquivo de vídeo.")}
        />
      )}
      <button className="player-control" aria-label="Anterior" title="Anterior" onClick={() => { playClick(); previousTrack(); }}>|◀</button>
      <button className="player-control play-control" aria-label={isPlaying ? "Pausar" : "Reproduzir"} title={isPlaying ? "Pausar" : "Reproduzir"} onClick={() => { playClick(); setIsPlaying(!isPlaying); }}>
        {isPlaying ? "Ⅱ" : "▶"}
      </button>
      <button className="player-control" aria-label="Próximo" title="Próximo" onClick={() => { playClick(); nextTrack(); }}>▶|</button>
      <span className="player-time">{formatTime(position)} / {formatTime(duration)}</span>
      <input
        className="seek-control"
        aria-label="Posição da reprodução"
        type="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={Math.min(position, duration || 0)}
        onChange={(event) => seek(Number(event.target.value))}
      />
      <label className="volume-control" title="Volume">
        ♪
        <input
          aria-label="Volume"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(event) => {
            const nextVolume = Number(event.target.value);
            setVolume(nextVolume);
            if (audioRef.current) audioRef.current.volume = nextVolume;
            if (videoRef.current) videoRef.current.volume = nextVolume;
          }}
        />
      </label>
      {currentTrack.kind === "video" && (
        <div className="video-player-actions">
          <button className="player-control theater-button" aria-label={theaterMode ? "Sair do modo teatro" : "Modo teatro"} title={theaterMode ? "Voltar ao player normal" : "Modo teatro"} onClick={toggleTheater}>{theaterMode ? "▣" : "▤"}</button>
          <button className={`player-control${isPictureInPicture ? " active" : ""}`} aria-label={isPictureInPicture ? "Sair do Picture-in-Picture" : "Picture-in-Picture"} title="Picture-in-Picture" onClick={() => { playClick(); void togglePictureInPicture(); }}>▣↗</button>
          <button className={`player-control${isFullscreen ? " active" : ""}`} aria-label={isFullscreen ? "Sair da tela cheia" : "Tela cheia"} title="Tela cheia" onClick={() => { playClick(); void toggleFullscreen(); }}>⛶</button>
        </div>
      )}
      <span className="playlist-count">{playlist.length} NA FILA</span>
      <button className="player-control eject-control" aria-label="Fechar / remover mídia" title="Fechar / remover mídia" onClick={() => void ejectCurrentMedia()}>✕</button>
    </div>
  );
}

export default function MediaPlayer() {
  const {
    mediaFiles,
    refreshMedia,
    playlist,
    addToPlaylist,
    removeFromPlaylist,
    currentTrack,
    playTrack,
    setActiveModule,
    isPlaying,
    setIsPlaying,
    theaterMode,
    setTheaterMode,
    setNotice,
  } = useHudStore();
  const [folders, setFolders] = useState<MediaLibraryFolder[]>([]);
  const [activeFolder, setActiveFolder] = useState("all");
  const [folderSettingsOpen, setFolderSettingsOpen] = useState(false);

  useEffect(() => {
    void invoke<MediaLibraryFolder[]>("list_library_folders")
      .then(setFolders)
      .catch((error: unknown) => setNotice(`Falha ao carregar as pastas da biblioteca: ${errorMessage(error)}`));
  }, [setNotice]);

  async function chooseFolder(folder: MediaLibraryFolder, path: string | null) {
    try {
      const updated = await invoke<MediaLibraryFolder[]>("set_library_folder", { id: folder.id, path });
      setFolders(updated);
      await refreshMedia();
      setNotice(path ? `Pasta ${folder.name} atualizada.` : `Pasta ${folder.name} restaurada.`);
    } catch (error) {
      setNotice(`Falha ao atualizar a pasta ${folder.name}: ${errorMessage(error)}`);
    }
  }

  async function selectFolder(folder: MediaLibraryFolder) {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: `Escolher pasta para ${folder.name}`,
      });
      if (typeof selected === "string") await chooseFolder(folder, selected);
    } catch (error) {
      setNotice(`Falha ao abrir o seletor de pastas: ${errorMessage(error)}`);
    }
  }

  async function installMediaTools() {
    try {
      await invoke("install_media_tools");
      setNotice("O instalador do yt-dlp e FFmpeg foi aberto. Reinicie o HUD//OS após concluir a instalação.");
    } catch (error) {
      setNotice(`Falha ao abrir o instalador: ${errorMessage(error)}`);
    }
  }

  const selectedFolder = folders.find((folder) => folder.id === activeFolder);
  const visibleFiles = selectedFolder
    ? mediaFiles.filter((file) => file.path.toLowerCase().startsWith(`${selectedFolder.path.replace(/[\\/]+$/, "").toLowerCase()}\\`))
    : mediaFiles;

  return (
    <section className="panel media-module">
      <div className="panel-header">
        <span>♫ MÚSICAS & VÍDEOS LOCAIS</span>
        <button className="text-button" onClick={() => void refreshMedia()}>ATUALIZAR ↻</button>
      </div>
      <div className="media-installer">
        <div><strong>FERRAMENTAS DE MÍDIA</strong><span>Instalar ou atualizar componentes de download e conversão.</span></div>
        <button className="button-secondary" onClick={() => void installMediaTools()}>INSTALAR / ATUALIZAR</button>
      </div>
      {currentTrack && (
        <div className="media-now-playing">
          <span className="media-now-icon" aria-hidden="true">{currentTrack.kind === "video" ? "▶" : "♫"}</span>
          <span className="media-now-info">
            <small>TOCANDO AGORA · {currentTrack.kind === "video" ? "VÍDEO" : "ÁUDIO"}</small>
            <strong title={currentTrack.path}>{currentTrack.name}</strong>
          </span>
          <button
            type="button"
            className="player-control play-control"
            aria-label={isPlaying ? "Pausar mídia" : "Reproduzir mídia"}
            title={isPlaying ? "Pausar" : "Reproduzir"}
            onClick={() => { playClick(); setIsPlaying(!isPlaying); }}
          >
            {isPlaying ? "Ⅱ" : "▶"}
          </button>
          {currentTrack.kind === "video" && (
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                if (!theaterMode) setActiveModule("media");
                setTheaterMode(!theaterMode);
              }}
            >
              {theaterMode ? "VOLTAR DO TEATRO" : "MODO TEATRO"}
            </button>
          )}
          <button
            type="button"
            className="player-control eject-control"
            title="Fechar / remover mídia"
            aria-label="Fechar / remover mídia"
            onClick={() => window.dispatchEvent(new Event("hud-eject-media"))}
          >
            ✕
          </button>
        </div>
      )}
      <div className="media-folder-tabs" aria-label="Categorias da biblioteca">
        <button className={activeFolder === "all" ? "active" : ""} onClick={() => setActiveFolder("all")}>TODOS</button>
        {folders.map((folder) => (
          <button
            key={folder.id}
            className={`${activeFolder === folder.id ? "active" : ""} ${!folder.available ? "unavailable" : ""}`}
            onClick={() => setActiveFolder(folder.id)}
            title={folder.path}
          >
            {folder.name}
          </button>
        ))}
        <button className="text-button folder-settings-toggle" onClick={() => setFolderSettingsOpen((open) => !open)}>
          {folderSettingsOpen ? "FECHAR PASTAS" : "GERENCIAR PASTAS"}
        </button>
      </div>
      {folderSettingsOpen && (
        <div className="media-folder-settings">
          {folders.map((folder) => (
            <div className="media-folder-row" key={folder.id}>
              <span><strong>{folder.name}</strong><small title={folder.path}>{folder.path}</small></span>
              <small className={folder.available ? "folder-ready" : "folder-unavailable"}>
                {folder.available ? folder.custom ? "PERSONALIZADA" : "PADRÃO" : "INDISPONÍVEL"}
              </small>
              <button className="text-button" onClick={() => void selectFolder(folder)}>ALTERAR</button>
              {folder.custom && <button className="text-button" onClick={() => void chooseFolder(folder, null)}>PADRÃO</button>}
            </div>
          ))}
        </div>
      )}
      <div className="media-library">
        <div className="mini-title">ARQUIVOS DETECTADOS ({visibleFiles.length})</div>
        {visibleFiles.length === 0 ? (
          <div className="empty-line">
            {selectedFolder && !selectedFolder.available
              ? "A pasta personalizada não está disponível. Reconecte a unidade ou escolha outro local."
              : "Nenhuma mídia encontrada nesta categoria."}
          </div>
        ) : visibleFiles.map((file) => (
          <div className="media-item" key={file.path}>
            <button className="media-play" aria-label={`Reproduzir ${file.name}`} onClick={() => playTrack(file)}>
              {currentTrack?.path === file.path ? "♫" : file.kind === "audio" ? "♪" : "▶"}
            </button>
            <strong title={file.path}>{file.name}</strong>
            <small>{file.kind.toUpperCase()} · {formatBytes(file.size)}</small>
            <button className="text-button" onClick={() => addToPlaylist(file)}>+ FILA</button>
          </div>
        ))}
      </div>
      <div className="playlist-section">
        <div className="mini-title">FILA DE REPRODUÇÃO ({playlist.length})</div>
        {playlist.length === 0 ? (
          <div className="empty-line">Adicione arquivos à fila para reprodução automática.</div>
        ) : playlist.map((file, index) => (
          <div className={`playlist-item ${currentTrack?.path === file.path ? "active" : ""}`} key={file.path}>
            <button onClick={() => playTrack(file)}><span>{String(index + 1).padStart(2, "0")}</span>{file.name}</button>
            <button className="text-button danger-text" onClick={() => removeFromPlaylist(file.path)}>REMOVER</button>
          </div>
        ))}
      </div>
    </section>
  );
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}
