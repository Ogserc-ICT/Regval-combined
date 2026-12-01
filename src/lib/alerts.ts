/**
 * Browser-side alerts shared by the bell (8b) and messages (Phase 12): the chime,
 * the one-tab-only claim, and the system pop-up preference. Browser only.
 */

// ---------------------------------------------------------------- sound (Web Audio, no file)

let audioCtx: AudioContext | null = null;

/** Browsers only allow sound after a click or key press on the page; call this on the first one. */
export function unlockAudio() {
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === "suspended") void audioCtx.resume();
  } catch {
    // No audio on this device.
  }
}

/** A short two-note chime; "message" is a softer, lower pair so the two can be told apart. */
export function chime(kind: "notification" | "message" = "notification") {
  const c = audioCtx;
  if (!c || c.state !== "running") return;
  const t0 = c.currentTime;
  const notes: [number, number][] =
    kind === "message"
      ? [
          [659.25, 0],
          [987.77, 0.1],
        ]
      : [
          [880, 0],
          [1318.5, 0.13],
        ];
  for (const [freq, at] of notes) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(kind === "message" ? 0.16 : 0.22, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.6);
    osc.connect(gain).connect(c.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 0.65);
  }
}

// ---------------------------------------------------------------- per-browser bits (storage may be blocked)

const DESKTOP_KEY = "ogserc:desktop-alerts";

export function readStore(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeStore(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private window or blocked storage: the preference just isn't remembered.
  }
}

/** With several tabs open, only the first to see an item chimes and pops up. */
export function claimAlert(storeKey: string, id: string): boolean {
  if (readStore(storeKey) === id) return false;
  writeStore(storeKey, id);
  return true;
}

export type DesktopState = "unsupported" | "denied" | "on" | "off";
export function desktopState(): DesktopState {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return Notification.permission === "granted" && readStore(DESKTOP_KEY) === "on" ? "on" : "off";
}

export async function setDesktopAlerts(on: boolean): Promise<DesktopState> {
  if (!on) {
    writeStore(DESKTOP_KEY, null);
    return desktopState();
  }
  if (typeof Notification === "undefined") return "unsupported";
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (permission === "granted") writeStore(DESKTOP_KEY, "on");
  return desktopState();
}

/** A system pop-up, if the person turned them on. Returns false when it could not be shown. */
export function popUp(title: string, body: string, tag: string, onClick: () => void): boolean {
  if (desktopState() !== "on") return false;
  try {
    const pop = new Notification(title, { body, tag, icon: "/icon.png" });
    pop.onclick = () => {
      window.focus();
      onClick();
      pop.close();
    };
    return true;
  } catch {
    // Some mobile browsers only allow pop-ups from a service worker.
    return false;
  }
}

/** The person is not looking at this tab. */
export const away = () => document.visibilityState !== "visible" || !document.hasFocus();
