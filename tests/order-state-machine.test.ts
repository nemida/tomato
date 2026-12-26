import { isLegalTransition } from '../src/orders/state-machine';

describe('order state machine', () => {
  it.each([
    ['PENDING_PAYMENT', 'PLACED', true],
    ['PENDING_PAYMENT', 'CANCELLED', true],
    ['PLACED', 'ACCEPTED', true],
    ['ACCEPTED', 'READY', true],
    ['READY', 'PICKED_UP', true],
    ['PICKED_UP', 'DELIVERED', true],
    ['DELIVERED', 'CANCELLED', false],
    ['READY', 'ACCEPTED', false],
    ['CANCELLED', 'PLACED', false]
  ] as const)('%s -> %s is legal: %s', (from, to, expected) => {
    expect(isLegalTransition(from, to)).toBe(expected);
  });
});
