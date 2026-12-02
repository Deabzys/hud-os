import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { useHudStore } from "../../store/useHudStore";
import type { ConversionProgress } from "../../types";
import { errorMessage } from "../../utils";

type QueueStatus = "pending" | "running" | "done" | "error";
type OutputFormat =
  | "mp4" | "webm" | "mkv" | "gif" | "discord10" | "discord25"
  | "mp3" | "wav" | "ogg" | "flac" | "png" | "jpg" | "webp";

interface QueueItem {
  path: string;
  status: QueueStatus;
  percent: number;
  message: string;
  outputPath: string;
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

export default function FileConverter() {
  const { setNotice } = useHudStore();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [format, setFormat] = useState<OutputFormat>("mp4");
  const [quality, setQuality] = useState(85);
  const [outputDir, setOutputDir] = useState("");
  const [starting, setStarting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const activeRef = useRef(true);

  function addPaths(paths: string[]) {
    const newPaths = paths.map((path) => path.trim()).filter(Boolean);
    setQueue((current) => {
      const existing = new Set(current.map((item) => item.path));
      const additions = newPaths
        .filter((path) => !existing.has(path))
        .map((path): QueueItem => ({
          path,
          status: "pending",
          percent: 0,
          message: "Aguardando conversão",
          outputPath: "",
        }));
      return [...current, ...additions];
    });
  }

  useEffect(() => {
    activeRef.current = true;
    let stop: (() => void) | undefined;
    let stopDrag: (() => void) | undefined;
    void listen<ConversionProgress>("conversion-progress", ({ payload }) => {
      if (!activeRef.current) return;
      setQueue((current) => current.map((item) =>
        item.path === payload.inputPath
          ? {
              ...item,
              status: payload.status,
              percent: payload.percent ?? item.percent,
              message: payload.message,
              outputPath: payload.outputPath,
            }
          : item,
      ));
      if (payload.status === "error") setNotice(payload.message);
    }).then((unlisten) => {
      if (activeRef.current) stop = unlisten;
      else unlisten();
    }).catch((error: unknown) => setNotice(`Falha ao acompanhar conversões: ${errorMessage(error)}`));
    void getCurrentWindow().onDragDropEvent((event) => {
      if (event.payload.type === "enter" || event.payload.type === "over") {
        setDragging(true);
      } else if (event.payload.type === "leave") {
        setDragging(false);
      } else if (event.payload.type === "drop") {
        setDragging(false);
        addPaths(event.payload.paths);
      }
    }).then((unlisten) => {
      if (activeRef.current) stopDrag = unlisten;
      else unlisten();
    }).catch((error: unknown) => setNotice(`Falha ao ativar Drag & Drop: ${errorMessage(error)}`));
    return () => {
      activeRef.current = false;
      stop?.();
      stopDrag?.();
    };
  }, [setNotice]);

  async function chooseFiles() {
    try {
      const selected = await open({
        multiple: true,
        title: "Selecionar arquivos para conversão",
        filters: [{
          name: "Mídia e imagens",
          extensions: [
            "mp4", "mkv", "webm", "mov", "avi", "m4v", "mp3", "wav", "flac",
            "m4a", "aac", "ogg", "png", "jpg", "jpeg", "webp", "gif",
          ],
        }],
      });
      if (typeof selected === "string") addPaths([selected]);
      else if (Array.isArray(selected)) addPaths(selected);
    } catch (error) {
      setNotice(`Falha ao selecionar arquivos: ${errorMessage(error)}`);
    }
  }

  async function chooseOutputDirectory() {
    try {
      const selected = await open({ directory: true, multiple: false, title: "Pasta de saída" });
      if (typeof selected === "string") setOutputDir(selected);
    } catch (error) {
      setNotice(`Falha ao selecionar pasta de saída: ${errorMessage(error)}`);
    }
  }

  async function startQueue() {
    const pending = queue.filter((item) => item.status === "pending" || item.status === "error");
    if (!pending.length) return;
    setStarting(true);
    for (const item of pending) {
      setQueue((current) => current.map((row) =>
        row.path === item.path ? { ...row, status: "running", percent: 0, message: "Preparando..." } : row,
      ));
      try {
        await invoke<string>("start_conversion", {
          inputPath: item.path,
          outputDir: outputDir || null,
          format,
          quality,
        });
      } catch (error) {
        const message = errorMessage(error);
        setQueue((current) => current.map((row) =>
          row.path === item.path ? { ...row, status: "error", message } : row,
        ));
        setNotice(message);
      }
    }
    setStarting(false);
  }

  async function openOutputDirectory() {
    try {
      await invoke("open_conversion_output", { path: outputDir || null });
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  const isImageOutput = format === "png" || format === "jpg" || format === "webp";
  const completedCount = queue.filter((item) => item.status === "done").length;

  return (
    <section className={`panel converter-panel${dragging ? " is-dragging" : ""}`}>
      <div className="panel-header">
        <span>⇄ CONVERSOR & COMPRESSOR</span>
        <span className="subtle">{completedCount}/{queue.length} CONCLUÍDOS</span>
      </div>
      <div className="converter-controls">
        <div className="converter-control">
          <label htmlFor="conversion-format">FORMATO / PRESET</label>
          <select id="conversion-format" value={format} onChange={(event) => setFormat(event.target.value as OutputFormat)}>
            <optgroup label="Vídeo">
              <option value="mp4">MP4 · H.264</option>
              <option value="webm">WEBM · VP9</option>
              <option value="mkv">MKV · H.264</option>
              <option value="gif">GIF · 15 FPS</option>
              <option value="discord10">Discord · alvo &lt; 10 MB</option>
              <option value="discord25">Discord · alvo &lt; 25 MB</option>
            </optgroup>
            <optgroup label="Áudio">
              <option value="mp3">MP3 · 320 kbps</option>
              <option value="wav">WAV</option>
              <option value="ogg">OGG</option>
              <option value="flac">FLAC</option>
            </optgroup>
            <optgroup label="Imagem">
              <option value="png">PNG</option>
              <option value="jpg">JPG</option>
              <option value="webp">WEBP</option>
            </optgroup>
          </select>
        </div>
        {isImageOutput && (
          <label className="converter-quality">
            QUALIDADE <b>{quality}%</b>
            <input type="range" min={10} max={100} value={quality} onChange={(event) => setQuality(Number(event.target.value))} />
          </label>
        )}
        <div className="converter-output">
          <span title={outputDir || "Downloads\\HUD-OS-Converted"}>SAÍDA · {outputDir ? basename(outputDir) : "Downloads / HUD-OS-Converted"}</span>
          <button className="button-secondary" type="button" onClick={() => void chooseOutputDirectory()}>ESCOLHER PASTA</button>
        </div>
      </div>
      <div
        className="converter-dropzone"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
      >
        <strong>{dragging ? "SOLTE OS ARQUIVOS PARA ADICIONAR" : "ARRASTE ARQUIVOS PARA ESTA ÁREA"}</strong>
        <span>Vídeo, áudio e imagens · fila local · sem upload</span>
        <button className="button-secondary" type="button" onClick={() => void chooseFiles()}>ESCOLHER ARQUIVOS</button>
      </div>
      <div className="converter-queue">
        {queue.map((item) => (
          <article className="converter-queue-item" key={item.path}>
            <div className="converter-file-name">
              <strong title={item.path}>{basename(item.path)}</strong>
              <small>{item.outputPath ? `→ ${basename(item.outputPath)}` : item.message}</small>
            </div>
            <div className="converter-progress">
              <div><i style={{ width: `${item.percent}%` }} /></div>
              <span>{item.status === "done" ? "CONCLUÍDO" : item.status === "error" ? "ERRO" : `${Math.round(item.percent)}%`}</span>
            </div>
            {item.status !== "running" && (
              <button
                className="text-button danger-text"
                type="button"
                aria-label={`Remover ${basename(item.path)} da fila`}
                onClick={() => setQueue((current) => current.filter((row) => row.path !== item.path))}
              >
                ×
              </button>
            )}
          </article>
        ))}
        {queue.length === 0 && <p className="converter-empty">Nenhum arquivo na fila ainda.</p>}
      </div>
      <div className="converter-footer">
        <button className="button-secondary" type="button" onClick={() => void openOutputDirectory()}>ABRIR PASTA DE SAÍDA ↗</button>
        <button className="button-primary" type="button" disabled={starting || !queue.some((item) => item.status === "pending" || item.status === "error")} onClick={() => void startQueue()}>
          {starting ? "INICIANDO FILA..." : "CONVERTER ARQUIVOS"}
        </button>
      </div>
      <div className="panel-note">FFmpeg é provisionado automaticamente quando necessário. A compressão Discord estima o bitrate e valida o tamanho final.</div>
    </section>
  );
}
