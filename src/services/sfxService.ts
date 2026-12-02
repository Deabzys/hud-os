type SoundName = "click" | "command" | "success" | "error" | "toggle";

const soundNotes: Record<SoundName, number[]> = {
  click: [720],
  command: [760, 1040],
  success: [660, 880, 1100],
  error: [260, 190],
  toggle: [520, 760],
};

let audioContext: AudioContext | undefined;

function readSetting<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : (JSON.parse(stored) as T);
  } catch {
    return fallback;
  }
}

function play(name: SoundName, forceEnabled = false) {
  const enabled = forceEnabled || readSetting("hud-sfx-enabled", false);
  const volume = readSetting("hud-sfx-volume", 0.25);
  if (!enabled || volume <= 0 || typeof window === "undefined") return;

  const AudioContextConstructor = window.AudioContext;
  if (!AudioContextConstructor) return;
  audioContext ??= new AudioContextConstructor();
  const context = audioContext;
  const start = context.currentTime;
  const notes = soundNotes[name];
  const duration = name === "success" ? 0.07 : 0.055;

  void context.resume().catch((error: unknown) => {
    console.warn("HUD//OS SFX could not resume the audio context:", error);
  });
  notes.forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const noteStart = start + index * 0.075;
    oscillator.type = name === "error" ? "triangle" : "sine";
    oscillator.frequency.setValueAtTime(frequency, noteStart);
    gain.gain.setValueAtTime(0.0001, noteStart);
    gain.gain.linearRampToValueAtTime(Math.min(0.08, volume * 0.08), noteStart + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(noteStart);
    oscillator.stop(noteStart + duration + 0.01);
  });
}

export const playClick = () => play("click");
export const playCommand = () => play("command");
export const playSuccess = () => play("success");
export const playError = () => play("error");
export const playToggle = (forceEnabled = false) => play("toggle", forceEnabled);

export function testSounds() {
  play("click", true);
  window.setTimeout(() => play("command", true), 160);
  window.setTimeout(() => play("success", true), 360);
  window.setTimeout(() => play("error", true), 650);
  window.setTimeout(() => play("toggle", true), 900);
}
