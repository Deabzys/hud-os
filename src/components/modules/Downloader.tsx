import { useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { audioDir, downloadDir, videoDir } from "@tauri-apps/api/path";
import { playClick, playCommand } from "../../services/sfxService";
import { useHudStore } from "../../store/useHudStore";
import type { DownloadFormat } from "../../types";
import { errorMessage } from "../../utils";

const formats: DownloadFormat[] = ["mp4", "mp3", "webm", "best", "gallery"];

export default function Downloader() {
  const {
    downloads,
    downloadFormat,
    setDownloadFormat,
    downloadDestination,
    setDownloadDestination,
    startDownload,
    cancelDownload,
    setNotice,
  } = useHudStore();
  const [url, setUrl] = useState("");
  const [choosingFolder, setChoosingFolder] = useState(false);
  const [selectedShortcut, setSelectedShortcut] = useState<"downloads" | "videos" | "music" | null>(
    () => downloadDestination ? null : "downloads",
  );

  async function chooseDestination() {
    setChoosingFolder(true);
    try {
      const selected = await open({ directory: true, multiple: false, title: "Pasta de destino" });
      if (typeof selected === "string") {
        setDownloadDestination(selected);
        setSelectedShortcut(null);
      }
    } catch (error) {
      setNotice(`Falha ao selecionar a pasta: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setChoosingFolder(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!url.trim()) return;
    playCommand();
    void startDownload(url, downloadFormat).then((started) => {
      if (started) setUrl("");
    });
  }

  async function chooseQuickDestination(
    shortcut: "downloads" | "videos" | "music",
    resolve: () => Promise<string>,
  ) {
    try {
      setDownloadDestination(await resolve());
      setSelectedShortcut(shortcut);
      playClick();
    } catch (error) {
      setNotice(`Não foi possível localizar essa pasta: ${errorMessage(error)}`);
    }
  }

  const destinationName = downloadDestination
    ? downloadDestination.split(/[\\/]/).filter(Boolean).pop() || "Pasta selecionada"
    : "Downloads";

  return (
    <section className="module-stack">
      <div className="panel">
        <div className="panel-header">
          <span>↓ BAIXAR VÍDEO, ÁUDIO OU GALERIA</span>
          <span className="subtle">YT-DLP · GALLERY-DL</span>
        </div>
        <div className="panel-body">
          <form className="download-form" onSubmit={submit}>
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="Cole uma URL HTTP/HTTPS..."
              aria-label="URL para baixar"
            />
            <button className="button-primary" disabled={!url.trim()}>INICIAR ↓</button>
          </form>
          <div className="format-options">
            {formats.map((item) => (
              <button
                type="button"
                key={item}
                className={downloadFormat === item ? "selected" : ""}
                onClick={() => {
                  playClick();
                  setDownloadFormat(item);
                }}
              >
                {item === "gallery" ? "IMAGENS / GALERIA (ORIGINAL)" : item.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="destination-card">
            <div className="destination-current">
              <span className="destination-icon" aria-hidden="true">📁</span>
              <span>
                <strong>{destinationName}</strong>
                <small>{downloadDestination || "Pasta Downloads padrão"}</small>
              </span>
            </div>
            <button
              className="button-secondary"
              type="button"
              disabled={choosingFolder}
              onClick={() => {
                playClick();
                void chooseDestination();
              }}
            >
              {choosingFolder ? "ABRINDO..." : "ESCOLHER PASTA"}
            </button>
          </div>
          <div className="destination-shortcuts" aria-label="Pastas rápidas">
            <button type="button" className={selectedShortcut === "downloads" ? "selected" : ""} onClick={() => void chooseQuickDestination("downloads", downloadDir)}>Downloads</button>
            <button type="button" className={selectedShortcut === "videos" ? "selected" : ""} onClick={() => void chooseQuickDestination("videos", videoDir)}>Vídeos</button>
            <button type="button" className={selectedShortcut === "music" ? "selected" : ""} onClick={() => void chooseQuickDestination("music", audioDir)}>Músicas</button>
          </div>
          <p className="hint">
            yt-dlp e FFmpeg são preparados quando necessário. Gallery-dl é usado para DeviantArt, Pixiv,
            ArtStation, Imgur e links diretos de imagem; o executável oficial é verificado por SHA-256.
          </p>
        </div>
      </div>
      <div className="panel">
        <div className="panel-header">
          <span>FILA DE DOWNLOAD</span>
          <span className="subtle">{downloads.length} ITEM(NS)</span>
        </div>
        <div className="panel-body job-list">
          {downloads.length === 0 ? (
            <div className="empty-line">A fila está vazia — adicione uma URL acima.</div>
          ) : downloads.map((job) => (
            <div className="job" key={job.id}>
              <div className="job-top">
                <span className="job-url">{job.label}</span>
                <b className={`job-status ${job.status}`}>
                  {job.status === "done" ? "CONCLUÍDO" : job.status === "error" ? "ERRO" : job.status === "cancelled" ? "CANCELADO" : `${Math.floor(job.percent)}%`}
                </b>
              </div>
              <div className="progress-track"><div style={{ width: `${job.percent}%` }} /></div>
              <div className="job-bottom">
                <span className="job-message">{job.message}</span>
                {(job.status === "queued" || job.status === "running") && (
                  <button className="text-button cancel-button" onClick={() => void cancelDownload(job.id)}>CANCELAR</button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
