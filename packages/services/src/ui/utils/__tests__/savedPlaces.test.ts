import { savedPlacesLabel } from '../savedPlaces';

describe('savedPlacesLabel', () => {
  it('lists every saved place once, in order', () => {
    expect(
      savedPlacesLabel({
        locations: [{ name: ' Barcelona ' }, { name: 'Madrid, Spain' }, { name: 'Barcelona' }],
      }),
    ).toBe('Barcelona · Madrid, Spain');
  });

  it('skips entries without a name and answers nothing when none is left', () => {
    expect(savedPlacesLabel({ locations: [{ id: 'a' }, null, { name: 'Madrid' }] })).toBe('Madrid');
    for (const user of [
      null,
      {},
      { locations: 'Madrid' },
      { locations: [] },
      { locations: [{ name: ' ' }] },
    ])
      expect(savedPlacesLabel(user)).toBeUndefined();
  });
});
