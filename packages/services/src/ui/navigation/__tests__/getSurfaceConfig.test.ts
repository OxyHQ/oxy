import { getSurfaceConfig, getSurfacePresentation } from '../surfaceRegistry';

/**
 * `getSurfaceConfig` resolves how a route renders. EVERY route is a responsive
 * `'sheet'` that MORPHS in place; NO route stacks (genuine overlays are Bloom-raw
 * calls outside this registry). These guard the routing contract.
 */
describe('getSurfaceConfig presentation', () => {
  it('defaults every route to the responsive sheet', () => {
    expect(getSurfaceConfig('PrivacySettings', {}).presentation).toBe('sheet');
    expect(getSurfaceConfig('HistoryView', {}).presentation).toBe('sheet');
    expect(getSurfacePresentation('PrivacySettings', {})).toBe('sheet');
  });

  it('morphs the surface for every route', () => {
    // NAV-WITHIN: drilling into these swaps the content inside ONE surface,
    // which reshapes the panel instead of hard-cutting.
    expect(getSurfaceConfig('PrivacySettings', {}).morph).toBe(true);
    expect(getSurfaceConfig('HistoryView', {}).morph).toBe(true);
  });

  it('never stacks any route — every screen morphs in place', () => {
    // `stacks` is the DECLARATIVE morph-vs-stack signal, and it is FALSE for
    // every route: overlays (action sheets / confirm / prompt) are Bloom-raw
    // `surfaces.present`/`confirm` calls outside this registry.
    expect(getSurfaceConfig('PrivacySettings', {}).stacks).toBe(false);
    expect(getSurfaceConfig('AccountDialog', {}).stacks).toBe(false);
  });

  it('renders the shared nav header on every route — nothing is headerless', () => {
    expect(getSurfaceConfig('PrivacySettings', {}).header).toBe(true);
    expect(getSurfaceConfig('PaymentGateway', {}).header).toBe(true);
    // The Dialog owns the scroll of every remaining route.
    expect(getSurfaceConfig('Supervision', {}).scrollable).toBe(true);
  });
});
