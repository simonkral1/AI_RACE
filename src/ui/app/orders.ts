import { ACTION_POINTS_PER_TURN } from '../../core/constants.js';
import { ActionChoice } from '../../core/types.js';

export const normalizeOrders = (orders: ActionChoice[]): ActionChoice[] =>
  orders.slice(0, ACTION_POINTS_PER_TURN).map(order => ({ ...order }));
