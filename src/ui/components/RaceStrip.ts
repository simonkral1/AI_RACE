import '../styles/hud.css';
import { factionSigil } from '../factionIdentity.js';
import { formatBandPercent } from '../hud/format.js';
import { LAB_MILESTONE_LABELS, LAB_MILESTONE_SHORT } from '../hud/progress.js';
import { trackPercent, TRACK_LENGTH } from '../hud/track.js';
import type { RaceModel, RacePip } from '../hud/adapter.js';

const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const riskClass = (band: { low: number; high: number }): string => {
  const mid = ((band.low + band.high) / 2) * 100;
  return mid >= 50 ? 'is-danger' : mid >= 25 ? 'is-warn' : 'is-ok';
};

const lc = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** One or two plain sentences about a pip, for its tooltip and accessible name. */
export function describePip(pip: RacePip): string {
  const parts: string[] = [];
  const position =
    pip.generation >= TRACK_LENGTH
      ? `${pip.name} has shipped all four milestones.`
      : `${pip.name} has shipped ${pip.generation} of 4 milestones; next is ${lc(pip.nextLabel)}.`;
  parts.push(position);
  if (pip.generation < TRACK_LENGTH) {
    parts.push(
      pip.knowledge === 'exact'
        ? `Progress toward it is ${Math.round(pip.progress * 100)}%${pip.isPlayer ? '' : ' (verified by intel)'}.`
        : pip.knowledge === 'band'
          ? 'Its progress toward the next milestone is only roughly known (public benchmarks).'
          : 'Its progress toward the next milestone is unverified; the whisker shows what you can know.',
    );
  }
  if (pip.risk) parts.push(`Launch risk ${formatBandPercent(pip.risk)}.`);
  if (pip.launchInQuarters !== null) parts.push(pip.launchInQuarters === 0 ? 'Launch window is open now.' : `Launch announced in ${plural(pip.launchInQuarters, 'quarter')}.`);
  if (pip.training) parts.push(`Training run ends in ${plural(pip.training.endsInQuarters, 'quarter')}.`);
  return parts.join(' ');
}

function chipsHtml(pip: RacePip): string {
  const chips: string[] = [];
  if (pip.training) chips.push(`<span class="race-chip race-chip--train">Train ${pip.training.endsInQuarters}q</span>`);
  if (pip.launchInQuarters !== null) chips.push(`<span class="race-chip race-chip--launch">${pip.launchInQuarters === 0 ? 'Launching' : `Launch ${pip.launchInQuarters}q`}</span>`);
  if (pip.risk) chips.push(`<span class="race-chip race-chip--risk ${riskClass(pip.risk)}">${formatBandPercent(pip.risk)}</span>`);
  return chips.join('');
}

function laneHtml(pip: RacePip, lane: number): string {
  const x = trackPercent(pip.pos);
  const whisker = pip.whisker
    ? `<span class="race-lane__whisker" style="left:${trackPercent(pip.whisker.low)}%;width:${trackPercent(pip.whisker.high) - trackPercent(pip.whisker.low)}%"></span>`
    : '';
  const launch = pip.launchInQuarters !== null ? `<span class="race-lane__goal" title="Announced launch window"></span>` : '';
  const tip = esc(describePip(pip));
  return (
    `<div class="race-lane${pip.isPlayer ? ' is-player' : ''}" style="--lane:${lane};--fc:${pip.color}">` +
    whisker +
    launch +
    `<button type="button" class="race-pip is-${pip.knowledge}${pip.isPlayer ? ' is-player' : ''}${pip.training ? ' is-training' : ''}" data-faction-id="${pip.id}" data-knowledge="${pip.knowledge}" ` +
    `style="left:${x}%" data-tip="${tip}" aria-label="${esc(pip.name)}. ${tip}">${factionSigil(pip.id, 13)}</button>` +
    `</div>`
  );
}

function govHtml(pip: RacePip): string {
  const segs = [0, 1, 2, 3]
    .map((i) => {
      const fill = pip.generation > i ? 1 : pip.generation === i && pip.knowledge === 'exact' ? pip.progress : 0;
      return `<i style="--fill:${fill.toFixed(2)}"></i>`;
    })
    .join('');
  const tip = esc(`${pip.name} has completed ${pip.generation} of 4 oversight milestones; next is ${lc(pip.nextLabel)}. Governments are not on the lab capability track.`);
  return (
    `<button type="button" class="race-gov${pip.isPlayer ? ' is-player' : ''}" data-faction-id="${pip.id}" style="--fc:${pip.color}" data-tip="${tip}" aria-label="${esc(pip.name)}. ${tip}">` +
    `<span class="race-gov__sigil">${factionSigil(pip.id, 14)}</span>` +
    `<span class="race-gov__name">${esc(pip.name)}</span>` +
    `<span class="race-gov__bar">${segs}</span>` +
    `</button>`
  );
}

/** Build the strip markup. Exported for tests. */
export function raceStripHtml(model: RaceModel): string {
  const playerLab = model.labs.find((lab) => lab.isPlayer);
  const playerGen = playerLab?.generation ?? 0;
  const labels = LAB_MILESTONE_LABELS.map(
    (label, i) =>
      `<span class="race-strip__label${playerGen > i ? ' is-reached' : ''}" style="left:${((i + 1) / TRACK_LENGTH) * 100}%"><span class="race-strip__label-full">${label}</span><span class="race-strip__label-short">${LAB_MILESTONE_SHORT[i]}</span></span>`,
  ).join('');
  const ticks = [0, 1, 2, 3]
    .map((i) => `<span class="race-strip__tick${playerGen > i ? ' is-reached' : ''}" style="left:${((i + 1) / TRACK_LENGTH) * 100}%"></span>`)
    .join('');
  const segments = [0, 1, 2, 3].map(() => '<span class="race-strip__segment"></span>').join('');
  const names = model.labs
    .map(
      (lab) =>
        `<div class="race-name${lab.isPlayer ? ' is-player' : ''}" style="--fc:${lab.color}"><span class="race-name__text">${esc(lab.name)}${lab.isPlayer ? ' <em>you</em>' : ''}</span><span class="race-name__chips">${chipsHtml(lab)}</span></div>`,
    )
    .join('');
  const lanes = model.labs.map((lab, i) => laneHtml(lab, i)).join('');
  const govs = model.governments.map(govHtml).join('');
  const { summary } = model;
  return (
    `<div class="race-strip" data-lanes="${model.labs.length}" style="--lanes:${model.labs.length}">` +
    `<div class="race-strip__summary is-${summary.tone}" data-tip="${esc(summary.detail)}" tabindex="0"><span class="race-strip__kicker">Race to deployment</span><span class="race-strip__headline"><span class="long">${esc(summary.headline)}</span><span class="short">${esc(summary.short)}</span></span></div>` +
    `<div class="race-strip__labels"><div class="race-strip__inner">${labels}</div></div>` +
    `<div class="race-strip__names">${names}</div>` +
    `<div class="race-strip__track"><div class="race-strip__inner">` +
    `<div class="race-strip__segments">${segments}</div>${ticks}${lanes}</div></div>` +
    `<div class="race-strip__govs"><span class="race-strip__kicker">Governments</span>${govs}</div>` +
    `</div>`
  );
}

/** Use the map's own marker selection so the dossier opens exactly as it does from the map. */
export function selectFactionOnMap(factionId: string): void {
  const open = document.querySelector(`.world-map__dossier[data-faction-id="${factionId}"]`);
  if (open) return;
  const core = document.querySelector<HTMLElement>(`.world-map__marker[data-faction-id="${factionId}"] .world-map__marker-core`);
  const marker = core?.closest<HTMLElement>('.world-map__marker');
  (core ?? marker)?.click();
}

export function renderRaceStrip(model: RaceModel): void {
  const slot = document.getElementById('raceStripSlot');
  if (!slot) return;
  slot.classList.add('race-strip-slot--hud');
  slot.innerHTML = raceStripHtml(model);
  if (!slot.dataset.bound) {
    slot.dataset.bound = '1';
    slot.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-faction-id]');
      if (target?.dataset.factionId) selectFactionOnMap(target.dataset.factionId);
    });
  }
}
