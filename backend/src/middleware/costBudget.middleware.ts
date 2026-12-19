import {
  createCostBudgetMiddleware as createWeightedBudget,
  type CostOperation,
} from './rate-limiter.middleware.js';

export function createCostBudgetMiddleware(input: {
  route: string;
  cost: number;
}) {
  if (!input.route.trim()) throw new Error('route is required');
  if (!Number.isSafeInteger(input.cost) || input.cost < 1) {
    throw new Error('cost must be a positive integer');
  }
  const operation: CostOperation = input.route.startsWith('analytics.')
    ? 'analytics'
    : 'export';
  return createWeightedBudget(operation, { cost: input.cost });
}
