/**
 * The endgame headline: who won, said correctly for the person reading it. Pure function of game state.
 *
 * Distinguishes: you won, you shared the win (a licensed launch that held), a rival won, a rival and a
 * government won together, catastrophe (nobody won), a crisis that ended a faction, and the turn-limit
 * outcomes. A contained launch failure is not an ending: the game goes on, so there is no headline for it.
 */
import type { GameState } from '../../core/types.js';
import { MAX_TURN } from '../../core/constants.js';

export type EndKind =
  | 'you_won'
  | 'you_shared'
  | 'rival_won'
  | 'rivals_shared'
  | 'catastrophe'
  | 'stalemate'
  | 'you_fell'
  | 'rival_fell';

export type EndTone = 'won' | 'shared' | 'lost' | 'catastrophe' | 'neutral';

export interface EndHeadline {
  kind: EndKind;
  tone: EndTone;
  /** Small label above the title: "Victory", "Shared victory", "Defeat", "Catastrophe", "No winner". */
  kicker: string;
  title: string;
  subtitle: string;
  /** Icon name in icons.ts. */
  icon: string;
  winnerId?: string;
  coWinnerId?: string;
}

const nameOf = (state: GameState, id: string | undefined): string => (id && state.factions[id]?.name) || 'A faction';

/** How each victory type reads when the player won it. */
const WON_TITLE: Record<string, string> = {
  safe_agi: 'You won the race',
  dominant: 'You won by technological dominance',
  public_trust: 'You won the public',
  regulatory: 'You won at the deadline',
  alliance: 'You built the coalition and won',
  control: 'You took control and won',
};

const WON_SUBTITLE: Record<string, string> = {
  safe_agi: 'Your launch held. The system you deployed did what you said it would.',
  dominant: 'You held a lead no rival could close, and the race was decided without a launch.',
  public_trust: 'Trusted products in more than one market made you the lab the public chose.',
  regulatory: 'Every lab stayed within the line through the final quarter, and the deadline went to your oversight.',
  alliance: 'Enough of the world was bound to your safety coalition that the race stopped being a race.',
  control: 'Every laboratory stayed under licence or injunction for long enough to count as control.',
};

const ICON: Record<string, string> = {
  safe_agi: 'brain',
  dominant: 'crown',
  public_trust: 'handshake',
  regulatory: 'scroll',
  alliance: 'globe',
  control: 'lock',
  governed_transition: 'handshake',
};

/** What a rival's win means, in the third person. */
const rivalSubtitle = (type: string | undefined, winner: string): string => {
  switch (type) {
    case 'safe_agi': return `${winner}'s launch held. The race is over, and you did not win it.`;
    case 'dominant': return `${winner} built a lead nobody could close. The race ended without a launch.`;
    case 'public_trust': return `${winner} won the public with trusted products in more than one market.`;
    case 'regulatory': return `${winner} reached the deadline with every lab inside the line, and took the win.`;
    case 'alliance': return `${winner} bound enough of the world to a safety coalition to end the race.`;
    case 'control': return `${winner} held every laboratory under licence or injunction long enough to count as control.`;
    default: return `${winner} won the race.`;
  }
};

/**
 * The headline for a finished campaign, or null while the game is still on (including after a contained
 * launch failure, which only sets a lab back).
 */
export const endgameHeadline = (state: GameState, playerId: string): EndHeadline | null => {
  if (!state.gameOver) return null;
  const type = state.victoryType;
  const winnerId = state.winnerId;
  const coWinnerId = state.coWinnerId;

  if (state.lossType === 'catastrophe' && !winnerId) {
    const loserId = state.loserId;
    const who = loserId === playerId ? 'Your' : `${nameOf(state, loserId)}'s`;
    return {
      kind: 'catastrophe',
      tone: 'catastrophe',
      kicker: 'Catastrophe',
      title: 'Catastrophe: nobody won',
      subtitle: `${who} launch failed catastrophically. The system escaped control, and the campaign ends here for everyone.`,
      icon: 'flame',
    };
  }

  if (winnerId) {
    const sharedWith = coWinnerId && coWinnerId !== winnerId ? coWinnerId : undefined;
    const playerWon = winnerId === playerId;
    const playerShared = sharedWith === playerId;
    if (sharedWith) {
      const winner = nameOf(state, winnerId);
      const partner = nameOf(state, sharedWith);
      if (playerWon || playerShared) {
        const other = playerWon ? partner : winner;
        return {
          kind: 'you_shared',
          tone: 'shared',
          kicker: 'Shared victory',
          title: 'You shared the win',
          subtitle: playerWon
            ? `A licensed launch held at a low risk band. ${other} licensed it, so ${other} shares the win: a governed transition.`
            : `${other}'s licensed launch held at a low risk band under your licence. You share the win: a governed transition.`,
          icon: ICON.governed_transition,
          winnerId,
          coWinnerId: sharedWith,
        };
      }
      return {
        kind: 'rivals_shared',
        tone: 'lost',
        kicker: 'Defeat',
        title: `${winner} and ${partner} won together`,
        subtitle: `${winner}'s licensed launch held at a low risk band, so ${partner} shares the win: a governed transition. You were not part of it.`,
        icon: ICON.governed_transition,
        winnerId,
        coWinnerId: sharedWith,
      };
    }
    if (playerWon) {
      return {
        kind: 'you_won',
        tone: 'won',
        kicker: 'Victory',
        title: WON_TITLE[type ?? ''] ?? 'You won',
        subtitle: WON_SUBTITLE[type ?? ''] ?? 'The campaign ended in your favour.',
        icon: ICON[type ?? ''] ?? 'crown',
        winnerId,
      };
    }
    const winner = nameOf(state, winnerId);
    return {
      kind: 'rival_won',
      tone: 'lost',
      kicker: 'Defeat',
      title: `${winner} won`,
      subtitle: rivalSubtitle(type, winner),
      icon: ICON[type ?? ''] ?? 'crown',
      winnerId,
    };
  }

  if (state.lossType && state.lossType !== 'catastrophe') {
    const loser = nameOf(state, state.loserId);
    const reason: Record<string, string> = {
      obsolescence: 'fell too far behind to matter',
      collapse: 'lost the public and could not recover',
      coup: 'lost its authority to the labs it was meant to oversee',
    };
    const why = reason[state.lossType] ?? 'ended';
    if (state.loserId === playerId) {
      return { kind: 'you_fell', tone: 'lost', kicker: 'Defeat', title: 'You lost', subtitle: `You ${why}.`, icon: state.lossType === 'coup' ? 'swords' : state.lossType === 'collapse' ? 'chevronsDown' : 'trendingDown' };
    }
    return { kind: 'rival_fell', tone: 'neutral', kicker: 'No winner', title: `${loser} fell out of the race`, subtitle: `${loser} ${why}. Nobody took the win.`, icon: 'clock' };
  }

  return {
    kind: 'stalemate',
    tone: 'neutral',
    kicker: 'No winner',
    title: state.turn >= MAX_TURN ? `Turn ${MAX_TURN}: nobody won` : 'The race ended with no winner',
    subtitle: 'The deadline passed with no launch that held, no lead nobody could close, and no regulatory win.',
    icon: 'clock',
  };
};
