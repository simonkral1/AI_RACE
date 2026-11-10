/**
 * Launch resolution beat (package U6): a full-screen moment when a launch resolves, before anything else.
 * Shows the outcome, the band the player could see beforehand, and what happens next. Then on to the
 * endgame (success or catastrophe) or back to play (contained failure).
 */
import '../styles/launch.css';
import { div, el, span, button } from './base.js';
import { BALANCE } from '../../core/constants.js';
import { factionSigil, getFactionIdentity } from '../factionIdentity.js';
import type { BeatData } from '../launch/launchState.js';
import { bandView } from '../launch/windowModel.js';
import { bandBar } from './LaunchWindow.js';

export interface LaunchBeatOptions {
  beat: BeatData;
  playerId: string;
  labName: string;
  /** The campaign is over: the next screen is the endgame. */
  endsGame: boolean;
  onContinue: () => void;
}

const OUTCOME_WORD = {
  success: { word: 'The system held' },
  contained: { word: 'It failed, and it was contained' },
  catastrophe: { word: 'It failed, and nothing contained it' },
} as const;

/** The lines under the outcome: what happens next, in plain words. */
export const nextSteps = (options: Pick<LaunchBeatOptions, 'beat' | 'playerId' | 'labName'>): string[] => {
  const { beat, playerId, labName } = options;
  const own = beat.labId === playerId;
  const actor = own ? 'You' : labName;
  const c = BALANCE.risk.contained;
  switch (beat.outcome) {
    case 'success':
      return [
        own ? 'Your launch is the one that counts. The race is decided.' : `${labName}'s launch is the one that counts. The race is decided.`,
        'The next screen says who won, and whether a government shares the win.',
      ];
    case 'contained':
      return [
        `${actor} ${own ? 'lose' : 'loses'} ${-c.capability} capability, ${-c.trust} trust and ${-c.capital} capital, and cannot launch again for ${c.relaunchCooldown} quarters.`,
        `Every lab loses public support. Governments gain influence and regulatory cover over their domestic labs, and global safety rises by ${c.globalSafetyModifier}.`,
        'The race goes on.',
      ];
    default:
      return [
        'The system escaped control. Nobody wins.',
        'The campaign ends here. The next screen shows how the race got to this point.',
      ];
  }
};

export const renderLaunchBeat = (options: LaunchBeatOptions): HTMLElement => {
  const { beat, playerId, labName, endsGame } = options;
  const info = OUTCOME_WORD[beat.outcome];
  const own = beat.labId === playerId;
  const root = div({
    className: `launch-beat launch-beat--${beat.outcome}`,
    id: 'launchBeat',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': `${labName} launch: ${info.word}` },
    dataset: { outcome: beat.outcome, labId: beat.labId },
  });
  const inner = div({ className: 'launch-beat__inner' });

  const mark = span({ className: 'launch-beat__sigil' });
  mark.style.setProperty('--fc', getFactionIdentity(beat.labId).color);
  mark.innerHTML = factionSigil(beat.labId, 44);
  inner.appendChild(mark);
  inner.appendChild(span({ className: 'launch-beat__kicker', text: `${own ? 'Your' : `${labName}'s`} launch` }));
  inner.appendChild(el('h2', { className: 'launch-beat__word', text: info.word }));

  const band = bandView(beat.shownBand);
  const shown = div({ className: 'launch-beat__band' });
  shown.appendChild(span({ className: 'launch-beat__band-label', text: 'The band you could see beforehand' }));
  shown.appendChild(span({ className: `launch-beat__band-value${band ? '' : ' is-unknown'}`, text: band ? band.label : 'You had no read' }));
  shown.appendChild(bandBar(band, 'Band shown beforehand'));
  shown.appendChild(span({
    className: 'launch-beat__band-note',
    text: band
      ? `Source: ${beat.shownSource.toLowerCase()}. A band is a range, not a promise: the real risk sat somewhere inside it, and this is how the draw fell.`
      : 'Nothing you had gave a read on this launch. Inspection, an evaluation agreement or espionage would have.',
  }));
  inner.appendChild(shown);

  const next = div({ className: 'launch-beat__next' });
  next.appendChild(span({ className: 'launch-beat__next-title', text: 'What happens next' }));
  for (const line of nextSteps({ beat, playerId, labName })) next.appendChild(el('p', { className: 'launch-beat__next-line', text: line }));
  inner.appendChild(next);

  const go = button({ className: 'launch-beat__continue', text: endsGame ? 'See how the race ended' : 'Back to the race', dataset: { beat: 'continue' } }) as HTMLButtonElement;
  go.type = 'button';
  go.addEventListener('click', options.onContinue);
  inner.appendChild(go);
  root.appendChild(inner);
  root.insertAdjacentHTML('afterbegin', `<span class="launch-beat__glow" aria-hidden="true"></span>`);
  return root;
};
