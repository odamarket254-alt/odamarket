const SOUND_PREF_KEY = 'oda_admin_order_sound_enabled';

let sharedAudioCtx: AudioContext | null = null;
let audioUnlocked = false;
let cachedWavDataUrl: string | null = null;
let lastPlayedAt = 0;

function getAudioContextClass(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (window.AudioContext || (window as any).webkitAudioContext || null) as typeof AudioContext | null;
}

function getSharedAudioContext(): AudioContext | null {
  const Ctx = getAudioContextClass();
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

/**
 * Generates an in-memory PCM WAV data URI of a pleasant 4-note retail order chime
 * used as an automatic fallback if Web Audio oscillators cannot start.
 */
function getOrderAlertWavUrl(): string | null {
  if (cachedWavDataUrl) return cachedWavDataUrl;
  if (typeof window === 'undefined' || typeof btoa !== 'function') return null;

  try {
    const sampleRate = 22050;
    const durationSec = 0.72;
    const totalSamples = Math.floor(sampleRate * durationSec);
    const notes = [
      { freq: 659.25, start: 0.0, dur: 0.16 },   // E5
      { freq: 830.61, start: 0.11, dur: 0.16 },  // G#5
      { freq: 987.77, start: 0.22, dur: 0.18 },  // B5
      { freq: 1318.51, start: 0.33, dur: 0.36 }  // E6
    ];

    const buffer = new ArrayBuffer(44 + totalSamples * 2);
    const view = new DataView(buffer);

    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + totalSamples * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, totalSamples * 2, true);

    for (let i = 0; i < totalSamples; i++) {
      const t = i / sampleRate;
      let sample = 0;

      for (const note of notes) {
        if (t >= note.start && t <= note.start + note.dur) {
          const localT = t - note.start;
          const attack = Math.min(1, localT / 0.012);
          const decay = Math.exp(-localT * (note.dur > 0.25 ? 6.5 : 10));
          const env = attack * decay;
          const fundamental = Math.sin(2 * Math.PI * note.freq * localT);
          const harmonic = 0.28 * Math.sin(2 * Math.PI * note.freq * 2 * localT);
          sample += (fundamental + harmonic) * env * 0.34;
        }
      }

      const clamped = Math.max(-0.95, Math.min(0.95, sample));
      view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
    }

    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    cachedWavDataUrl = `data:audio/wav;base64,${btoa(binary)}`;
    return cachedWavDataUrl;
  } catch {
    return null;
  }
}

export function isOrderAlertSoundEnabled(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    const raw = window.localStorage.getItem(SOUND_PREF_KEY);
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function setOrderAlertSoundEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // Ignore storage errors
  }
}

export function isOrderAudioUnlocked(): boolean {
  return audioUnlocked || (sharedAudioCtx?.state === 'running');
}

/**
 * Unlocks Web Audio during any genuine user interaction so subsequent
 * background SSE / Realtime order events can play sound reliably.
 */
export async function unlockOrderAlertAudio(): Promise<boolean> {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return false;

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    // Play a 1-sample silent buffer once to unlock iOS Safari & Chrome audio pipelines
    if (!audioUnlocked && ctx.state === 'running') {
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
      audioUnlocked = true;
    }

    return ctx.state === 'running';
  } catch {
    return false;
  }
}

function playViaHtmlAudioFallback(): boolean {
  try {
    if (typeof Audio === 'undefined') return false;
    const url = getOrderAlertWavUrl();
    if (!url) return false;
    const audio = new Audio(url);
    audio.volume = 0.85;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Autoplay blocked by browser until user interacts
      });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Plays an unmistakable, pleasant 4-note retail order alert chime whenever
 * the admin receives a new customer order.
 */
export async function playOrderAlertSound(options?: { force?: boolean }): Promise<boolean> {
  if (!options?.force && !isOrderAlertSoundEnabled()) {
    return false;
  }

  // Cooldown prevents stacked audio when rapid bursts occur simultaneously
  const nowMs = Date.now();
  if (!options?.force && nowMs - lastPlayedAt < 700) {
    return false;
  }
  lastPlayedAt = nowMs;

  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          // Will fall back to HTMLAudio below if still suspended
        }
      }

      if (ctx.state === 'running') {
        audioUnlocked = true;
        const startTime = ctx.currentTime + 0.01;
        const notes = [
          { freq: 659.25, start: 0.0, duration: 0.16, peak: 0.28 },   // E5
          { freq: 830.61, start: 0.11, duration: 0.16, peak: 0.30 },  // G#5
          { freq: 987.77, start: 0.22, duration: 0.18, peak: 0.32 },  // B5
          { freq: 1318.51, start: 0.33, duration: 0.38, peak: 0.36 }  // E6
        ];

        for (const note of notes) {
          const t0 = startTime + note.start;
          const osc = ctx.createOscillator();
          const overtone = ctx.createOscillator();
          const gain = ctx.createGain();
          const overtoneGain = ctx.createGain();

          osc.type = 'triangle';
          osc.frequency.setValueAtTime(note.freq, t0);

          overtone.type = 'sine';
          overtone.frequency.setValueAtTime(note.freq * 2, t0);

          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.exponentialRampToValueAtTime(note.peak, t0 + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.duration);

          overtoneGain.gain.setValueAtTime(0.0001, t0);
          overtoneGain.gain.exponentialRampToValueAtTime(note.peak * 0.28, t0 + 0.012);
          overtoneGain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.duration * 0.85);

          osc.connect(gain);
          overtone.connect(overtoneGain);
          gain.connect(ctx.destination);
          overtoneGain.connect(ctx.destination);

          osc.start(t0);
          overtone.start(t0);
          osc.stop(t0 + note.duration + 0.02);
          overtone.stop(t0 + note.duration + 0.02);
        }

        return true;
      }
    }
  } catch {
    // Fall through to HTMLAudio fallback
  }

  return playViaHtmlAudioFallback();
}
