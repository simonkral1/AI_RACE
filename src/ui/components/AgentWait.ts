/**
 * The visible pause when a faction's agent did not deliver (see src/ai/agentRetry.ts): a card that names who the
 * quarter is waiting for and offers "Retry" or "Continue without them this quarter". Several factions can be
 * waiting at once; each gets a row. `askAgentWait` resolves when the player picks; the row disappears then.
 */
import '../styles/agents.css';
import type { WaitChoice } from '../../ai/agentRetry.js';

interface Waiting {
  id: number;
  who: string;
  reason: string;
  resolve: (choice: WaitChoice) => void;
}

let waiting: Waiting[] = [];
let nextId = 1;
let root: HTMLElement | null = null;

/** Names of the factions the quarter is currently paused on (for tests and status lines). */
export const waitingForAgents = (): string[] => waiting.map((entry) => entry.who);

const finish = (id: number, choice: WaitChoice): void => {
  const entry = waiting.find((item) => item.id === id);
  if (!entry) return;
  waiting = waiting.filter((item) => item.id !== id);
  paint();
  entry.resolve(choice);
};

const paint = (): void => {
  if (!waiting.length) {
    root?.remove();
    root = null;
    return;
  }
  if (!root) {
    root = document.createElement('div');
    root.id = 'agentWait';
    root.className = 'agent-wait';
    root.setAttribute('role', 'alertdialog');
    root.setAttribute('aria-live', 'assertive');
    root.setAttribute('aria-label', 'Waiting for agents');
    document.body.appendChild(root);
  }
  const card = document.createElement('div');
  card.className = 'agent-wait__card';
  const title = document.createElement('div');
  title.className = 'agent-wait__title';
  title.textContent = 'The quarter is paused';
  card.appendChild(title);
  for (const entry of waiting) {
    const row = document.createElement('div');
    row.className = 'agent-wait__row';
    row.dataset.agentWaitFor = entry.who;
    const text = document.createElement('div');
    text.className = 'agent-wait__text';
    const lead = document.createElement('strong');
    lead.className = 'agent-wait__lead';
    lead.textContent = `Waiting for ${entry.who}'s reply.`;
    const reason = document.createElement('span');
    reason.className = 'agent-wait__reason';
    reason.textContent = entry.reason;
    text.append(lead, reason);
    const actions = document.createElement('div');
    actions.className = 'agent-wait__actions';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'agent-wait__btn agent-wait__btn--retry';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => finish(entry.id, 'retry'));
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'agent-wait__btn agent-wait__btn--skip';
    skip.textContent = 'Continue without them this quarter';
    skip.addEventListener('click', () => finish(entry.id, 'skip'));
    actions.append(retry, skip);
    row.append(text, actions);
    card.appendChild(row);
  }
  root.replaceChildren(card);
};

/** Show the pause for one faction (or the analyst) and wait for the player's choice. */
export const askAgentWait = (who: string, reason: string): Promise<WaitChoice> =>
  new Promise<WaitChoice>((resolve) => {
    waiting = [...waiting, { id: nextId++, who, reason, resolve }];
    paint();
  });

/** Drop every pause without a choice (new campaign): each waiting step continues without them. */
export const clearAgentWaits = (): void => {
  const pending = waiting;
  waiting = [];
  paint();
  for (const entry of pending) entry.resolve('skip');
};
