import { AI_LABELING_CONFIG, CARD_EXTRACTION_CONFIG } from '../email.config';

describe('email inference enablement', () => {
  it('keeps card extraction disabled until a reviewed change enables it', () => {
    expect(CARD_EXTRACTION_CONFIG.enabled).toBe(false);
  });

  it('keeps AI labeling disabled until a reviewed change enables it', () => {
    expect(AI_LABELING_CONFIG.enabled).toBe(false);
  });
});
