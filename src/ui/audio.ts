// Back-compat facade: the old API, now backed by src/ui/audio/{core,sfx}.ts.
import { isAudioEnabled as enabled, setAudioEnabled, toggleAudioEnabled, setSfxVolume } from './audio/core.js';
import { playCue } from './audio/sfx.js';

export const getAudioManager = () => ({
  click: () => playCue('click'),
  hover: () => undefined,
  select: () => playCue('click'),
  advance: () => playCue('advance'),
  event: () => playCue('event'),
  save: () => playCue('save'),
  load: () => playCue('load'),
  victory: () => playCue('victory'),
  defeat: () => playCue('defeat'),
  warning: () => playCue('warning'),
  research: () => playCue('researchChosen'),
  isEnabled: enabled,
  toggle: () => { const on = toggleAudioEnabled(); if (on) playCue('click'); return on; },
  setEnabled: setAudioEnabled,
  setVolume: setSfxVolume,
});

export const playClick = () => playCue('click');
export const playHover = () => undefined;
export const playSelect = () => playCue('click');
export const playAdvance = () => playCue('advance');
export const playEvent = () => playCue('event');
export const playSave = () => playCue('save');
export const playLoad = () => playCue('load');
export const playVictory = () => playCue('victory');
export const playDefeat = () => playCue('defeat');
export const playWarning = () => playCue('warning');
export const playResearch = () => playCue('researchChosen');
export const toggleAudio = () => getAudioManager().toggle();
export const isAudioEnabled = enabled;
