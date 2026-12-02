import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { playClick, playSuccess, playToggle, testSounds } from "../../services/sfxService";
import { openProviderKeyPage } from "../../services/aiService";
import { useHudStore } from "../../store/useHudStore";
import { DEFAULT_HUD_PREFERENCES } from "../../types";
import type { HudPreferences } from "../../types";
import { errorMessage } from "../../utils";

type SettingsTab = "general" | "appearance" | "css" | "audio" | "about";

const tabs: Array<{ id: SettingsTab; label: string }> = [
  { id: "general", label: "Geral & IA" },
  { id: "appearance", label: "Aparência & Tema" },
  { id: "css", label: "Quick CSS" },
  { id: "audio", label: "Áudio & SFX" },
  { id: "about", label: "Sobre" },
];

const presets: Array<{ name: string; colors: Pick<HudPreferences, "accent" | "accent2" | "background" | "panel"> }> = [
  { name: "Cyber Ciano", colors: { accent: "#00ffc8", accent2: "#7c3aed", background: "#0a0a0f", panel: "#111118" } },
  { name: "Crimson Red", colors: { accent: "#f43f5e", accent2: "#fb923c", background: "#10090d", panel: "#1a1118" } },
  { name: "Matrix Green", colors: { accent: "#39ff14", accent2: "#00a86b", background: "#060d08", panel: "#0d1710" } },
  { name: "Synthwave Purple", colors: { accent: "#c084fc", accent2: "#ec4899", background: "#100a18", panel: "#1a1025" } },
  { name: "Stealth Dark", colors: { accent: "#94a3b8", accent2: "#64748b", background: "#080a0d", panel: "#11151a" } },
];

function hexToRgb(hex: string): [number, number, number] {
  const match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return match
    ? [Number.parseInt(match[1], 16), Number.parseInt(match[2], 16), Number.parseInt(match[3], 16)]
    : [0, 0, 0];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [hexDraft, setHexDraft] = useState(value);
  const rgb = hexToRgb(value);
  const [rgbDraft, setRgbDraft] = useState(() => rgb.join(", "));

  useEffect(() => {
    setHexDraft(value);
    setRgbDraft(rgb.join(", "));
  }, [value]);

  function updateChannel(channel: number, next: number) {
    const updated: [number, number, number] = [...rgb];
    updated[channel] = next;
    onChange(rgbToHex(updated));
  }

  return (
    <div className="theme-color-field">
      <label>{label}</label>
      <div className="theme-color-heading">
        <input aria-label={`${label} seletor de cor`} type="color" value={value} onChange={(event) => onChange(event.target.value)} />
        <input
          aria-label={`${label} HEX`}
          type="text"
          value={hexDraft}
          maxLength={7}
          onChange={(event) => {
            const draft = event.target.value;
            setHexDraft(draft);
            if (/^#[0-9a-f]{6}$/i.test(draft)) onChange(draft);
          }}
          onBlur={() => setHexDraft(value)}
        />
        <input
          aria-label={`${label} RGB`}
          type="text"
          value={rgbDraft}
          placeholder="R, G, B"
          onChange={(event) => {
            const draft = event.target.value;
            setRgbDraft(draft);
            const match = /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/.exec(draft);
            if (!match) return;
            const channels: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
            if (channels.every((channel) => channel <= 255)) {
              onChange(rgbToHex(channels));
            }
          }}
          onBlur={() => setRgbDraft(rgb.join(", "))}
        />
      </div>
      {(["R", "G", "B"] as const).map((channel, index) => (
        <label className="rgb-slider" key={channel}>
          <span>{channel}</span>
          <input
            type="range"
            min={0}
            max={255}
            value={rgb[index]}
            aria-label={`${label} canal ${channel}`}
            onChange={(event) => updateChannel(index, Number(event.target.value))}
          />
          <small>{rgb[index]}</small>
        </label>
      ))}
    </div>
  );
}

export default function Settings() {
  const {
    aiSettings,
    updateAiSettings,
    saveAiSettings,
    hudPreferences,
    updateHudPreferences,
    setNotice,
  } = useHudStore();
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const [wallpaperUrlDraft, setWallpaperUrlDraft] = useState(hudPreferences.wallpaperUrl);

  useEffect(() => setWallpaperUrlDraft(hudPreferences.wallpaperUrl), [hudPreferences.wallpaperUrl]);

  async function getOpenRouterKey() {
    try {
      await openProviderKeyPage("openrouter");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  async function openCreatorProfile() {
    try {
      await invoke("open_creator_profile");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }

  async function chooseWallpaper() {
    try {
      const selected = await open({
        multiple: false,
        title: "Escolher imagem de fundo",
        filters: [{ name: "Imagens", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (typeof selected === "string") {
        updateHudPreferences({ wallpaperPath: selected, wallpaperUrl: "" });
      }
    } catch (error) {
      setNotice(`Falha ao escolher a imagem: ${errorMessage(error)}`);
    }
  }

  function setWallpaperUrl(value: string) {
    const trimmed = value.trim();
    if (!trimmed) {
      updateHudPreferences({ wallpaperPath: "", wallpaperUrl: "" });
      return;
    }
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        setNotice("Use uma URL de imagem HTTP ou HTTPS.");
        return;
      }
      updateHudPreferences({ wallpaperPath: "", wallpaperUrl: url.href });
    } catch {
      if (trimmed.startsWith("http")) setNotice("Informe uma URL de imagem válida.");
    }
  }

  const wallpaperLabel = hudPreferences.wallpaperPath
    ? hudPreferences.wallpaperPath.split(/[\\/]/).filter(Boolean).pop()
    : hudPreferences.wallpaperUrl || "Nenhuma imagem selecionada";

  return (
    <section className="panel settings-panel">
      <div className="panel-header">
        <span>⚙ CONFIGURAÇÕES</span>
        <span className="subtle">ALTERAÇÕES SALVAS AUTOMATICAMENTE</span>
      </div>
      <nav className="settings-tabs" aria-label="Abas de configurações">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={activeTab === tab.id ? "active" : ""}
            aria-current={activeTab === tab.id ? "page" : undefined}
            onClick={() => {
              playClick();
              setActiveTab(tab.id);
            }}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <div className="settings-tab-content">
        {activeTab === "general" && (
          <div className="settings-grid">
            <section className="settings-section">
              <h2>CHAT / TEXTO</h2>
              <label htmlFor="chat-provider">PROVEDOR</label>
              <select
                id="chat-provider"
                value={aiSettings.chatProvider}
                onChange={(event) => updateAiSettings({ chatProvider: event.target.value as typeof aiSettings.chatProvider })}
              >
                <option value="openrouter">OpenRouter · roteamento automático</option>
                <option value="custom">Custom OpenAI-compatible</option>
              </select>

              {aiSettings.chatProvider === "openrouter" ? (
                <>
                  <label htmlFor="openrouter-key">OPENROUTER API KEY</label>
                  <div className="settings-key-row">
                    <input
                      id="openrouter-key"
                      type="password"
                      autoComplete="off"
                      value={aiSettings.openRouterApiKey}
                      onChange={(event) => updateAiSettings({ openRouterApiKey: event.target.value })}
                      placeholder="sk-or-v1-..."
                    />
                    <button className="button-secondary" type="button" onClick={() => void getOpenRouterKey()}>
                      OBTER CHAVE GRÁTIS ↗
                    </button>
                  </div>
                  <label htmlFor="openrouter-model">MODELO PADRÃO</label>
                  <input
                    id="openrouter-model"
                    value={aiSettings.openRouterModel}
                    onChange={(event) => updateAiSettings({ openRouterModel: event.target.value })}
                    placeholder="openrouter/free"
                  />
                  <p className="hint">Modelos com HTTP 429 ou 503 tentam novamente com openrouter/free.</p>
                </>
              ) : (
                <>
                  <label htmlFor="custom-base-url">BASE URL</label>
                  <input
                    id="custom-base-url"
                    type="url"
                    value={aiSettings.customBaseUrl}
                    onChange={(event) => updateAiSettings({ customBaseUrl: event.target.value })}
                    placeholder="https://api.example.com/v1"
                  />
                  <label htmlFor="custom-key">API KEY</label>
                  <input
                    id="custom-key"
                    type="password"
                    autoComplete="off"
                    value={aiSettings.customApiKey}
                    onChange={(event) => updateAiSettings({ customApiKey: event.target.value })}
                    placeholder="Sua chave de API"
                  />
                  <label htmlFor="custom-model">MODELO</label>
                  <input
                    id="custom-model"
                    value={aiSettings.customModel}
                    onChange={(event) => updateAiSettings({ customModel: event.target.value })}
                    placeholder="Nome do modelo"
                  />
                  <p className="hint">APIs remotas exigem HTTPS; HTTP é aceito apenas em localhost.</p>
                </>
              )}
              <button
                className="button-primary settings-save-button"
                type="button"
                onClick={() => {
                  playSuccess();
                  saveAiSettings();
                }}
              >
                SALVAR CONFIGURAÇÕES DE IA
              </button>
            </section>
            <section className="settings-section">
              <h2>GERAÇÃO DE IMAGENS</h2>
              <p className="hint">
                O site oficial do Perchance abre diretamente em um WebView dedicado.
                A geração acontece no próprio site e não exige chave de API.
              </p>
            </section>
          </div>
        )}

        {activeTab === "appearance" && (
          <div className="settings-grid">
            <section className="settings-section">
              <div className="settings-section-heading">
                <h2>CORES DO HUD</h2>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    updateHudPreferences({
                      accent: DEFAULT_HUD_PREFERENCES.accent,
                      accent2: DEFAULT_HUD_PREFERENCES.accent2,
                      background: DEFAULT_HUD_PREFERENCES.background,
                      panel: DEFAULT_HUD_PREFERENCES.panel,
                    });
                    playSuccess();
                  }}
                >
                  RESTAURAR PADRÃO
                </button>
              </div>
              <div className="theme-preset-list">
                {presets.map((preset) => (
                  <button
                    type="button"
                    key={preset.name}
                    title={`Aplicar tema ${preset.name}`}
                    onClick={() => {
                      updateHudPreferences(preset.colors);
                      playClick();
                    }}
                  >
                    <i style={{ background: preset.colors.accent }} />
                    {preset.name}
                  </button>
                ))}
              </div>
              <ColorField label="Cor principal" value={hudPreferences.accent} onChange={(accent) => updateHudPreferences({ accent })} />
              <ColorField label="Cor secundária" value={hudPreferences.accent2} onChange={(accent2) => updateHudPreferences({ accent2 })} />
              <ColorField label="Fundo principal" value={hudPreferences.background} onChange={(background) => updateHudPreferences({ background })} />
              <ColorField label="Painéis" value={hudPreferences.panel} onChange={(panel) => updateHudPreferences({ panel })} />
            </section>

            <section className="settings-section">
              <h2>PAPEL DE PAREDE</h2>
              <p className="hint wallpaper-file-name" title={wallpaperLabel}>{wallpaperLabel}</p>
              <button className="button-secondary" type="button" onClick={() => void chooseWallpaper()}>
                ESCOLHER IMAGEM LOCAL
              </button>
              <label htmlFor="wallpaper-url">OU USAR UMA URL</label>
              <input
                id="wallpaper-url"
                type="url"
                placeholder="https://site/imagem.jpg"
                value={wallpaperUrlDraft}
                onChange={(event) => setWallpaperUrlDraft(event.target.value)}
                onBlur={(event) => {
                  setWallpaperUrl(event.target.value);
                }}
              />
              {hudPreferences.wallpaperPath && (
                <img
                  className="wallpaper-preview"
                  src={convertFileSrc(hudPreferences.wallpaperPath)}
                  alt="Prévia do papel de parede"
                />
              )}
              <label htmlFor="wallpaper-opacity">Opacidade da imagem · {hudPreferences.wallpaperOpacity}%</label>
              <input
                id="wallpaper-opacity"
                type="range"
                min={0}
                max={100}
                value={hudPreferences.wallpaperOpacity}
                onChange={(event) => updateHudPreferences({ wallpaperOpacity: Number(event.target.value) })}
              />
              <label htmlFor="wallpaper-blur">Desfoque · {hudPreferences.wallpaperBlur}px</label>
              <input
                id="wallpaper-blur"
                type="range"
                min={0}
                max={20}
                value={hudPreferences.wallpaperBlur}
                onChange={(event) => updateHudPreferences({ wallpaperBlur: Number(event.target.value) })}
              />
              <label htmlFor="wallpaper-darken">Escurecimento · {hudPreferences.wallpaperDarken}%</label>
              <input
                id="wallpaper-darken"
                type="range"
                min={0}
                max={100}
                value={hudPreferences.wallpaperDarken}
                onChange={(event) => updateHudPreferences({ wallpaperDarken: Number(event.target.value) })}
              />
            </section>
          </div>
        )}

        {activeTab === "css" && (
          <section className="settings-section quick-css-section">
            <div className="settings-section-heading">
              <h2>CSS PERSONALIZADO</h2>
              <label className="settings-switch">
                <input
                  type="checkbox"
                  checked={hudPreferences.quickCssEnabled}
                  onChange={(event) => {
                    updateHudPreferences({ quickCssEnabled: event.target.checked });
                    playToggle(event.target.checked);
                  }}
                />
                <span>ATIVAR QUICK CSS</span>
              </label>
            </div>
            <p className="hint">Seu CSS é salvo localmente e aplicado imediatamente enquanto estiver ativado.</p>
            <textarea
              className="quick-css-editor"
              spellCheck={false}
              value={hudPreferences.quickCss}
              onChange={(event) => updateHudPreferences({ quickCss: event.target.value })}
              placeholder={`/* Exemplo */\n.nav-item { border-radius: 8px; }`}
              aria-label="Editor Quick CSS"
            />
            <button type="button" className="text-button" onClick={() => updateHudPreferences({ quickCss: "" })}>
              LIMPAR CSS
            </button>
          </section>
        )}

        {activeTab === "audio" && (
          <section className="settings-section audio-settings-section">
            <h2>EFEITOS SONOROS</h2>
            <label className="settings-switch">
              <input
                type="checkbox"
                checked={hudPreferences.sfxEnabled}
                onChange={(event) => {
                  updateHudPreferences({ sfxEnabled: event.target.checked });
                  playToggle(event.target.checked);
                }}
              />
              <span>ATIVAR SFX</span>
            </label>
            <label htmlFor="sfx-volume">Volume · {hudPreferences.sfxVolume}%</label>
            <input
              id="sfx-volume"
              type="range"
              min={0}
              max={100}
              value={hudPreferences.sfxVolume}
              onChange={(event) => updateHudPreferences({ sfxVolume: Number(event.target.value) })}
            />
            <p className="hint">Sons leves de navegação, comandos, confirmação e erro são sintetizados localmente.</p>
            <button type="button" className="button-secondary settings-test-sfx" onClick={testSounds}>
              TESTAR SONS
            </button>
          </section>
        )}

        {activeTab === "about" && (
          <section className="settings-section about-section">
            <div className="about-mark">HUD<span>//</span>OS</div>
            <h2>AMBIENTE DESKTOP MODULAR</h2>
            <p>Um espaço local para mídia, downloads, ferramentas e navegação.</p>
            <button type="button" className="button-secondary" onClick={() => void openCreatorProfile()}>
              GITHUB · DEABZYS ↗
            </button>
          </section>
        )}

      </div>
    </section>
  );
}
