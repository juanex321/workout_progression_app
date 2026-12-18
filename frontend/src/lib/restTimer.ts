import { useSyncExternalStore } from "react";

export const REST_SECONDS = 10;

export type RestTimerState = { label: string; startedAt: number } | null;

let state: RestTimerState = null;
let audio: AudioContext | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function startRest(label: string, now = Date.now()) {
  state = { label, startedAt: now };
  emit();
  // Created/resumed inside the log tap so the browser lets us beep later.
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    audio ??= Ctx ? new Ctx() : null;
    void audio?.resume();
  } catch {}
}

export function stopRest(label?: string) {
  if (!state || (label !== undefined && state.label !== label)) return;
  state = null;
  emit();
}

export function getRest() {
  return state;
}

export function restAlert() {
  try {
    navigator.vibrate?.([200, 100, 200]);
  } catch {}
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = 880;
  gain.gain.value = 0.2;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.25);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useRestTimer() {
  return useSyncExternalStore(subscribe, getRest, () => null);
}
