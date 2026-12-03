import { creditsForPricedUsd } from '../creditPricing';

it('converts priced USD to whole credits with the Alia minimum and rounding rule', () => {
  expect(creditsForPricedUsd(0)).toBe(1);
  expect(creditsForPricedUsd(0.001)).toBe(1);
  expect(creditsForPricedUsd(0.00101)).toBe(2);
  expect(creditsForPricedUsd(0.1 + 0.2)).toBe(300);
  expect(creditsForPricedUsd(0.001, 0.002, 2)).toBe(2);
});
