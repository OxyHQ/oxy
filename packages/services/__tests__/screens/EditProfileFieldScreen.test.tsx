/**
 * `EditProfileFieldScreen` — every field an app can name opens an editor with
 * something to edit. Apps open it by name with untyped props, and `location`
 * (what Mention's settings send) used to open a titled dialog with nothing in it.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

const saveProfile = jest.fn(async (_updates: unknown) => true);
const updateField = jest.fn(async (_field: string, _value: unknown) => true);
let user: Record<string, unknown> = {};

jest.mock('../../src/ui/hooks/useProfileEditing', () => ({
  useProfileEditing: () => ({ saveProfile, updateField, isSaving: false }),
}));
jest.mock('../../src/ui/hooks/queries/useAccountQueries', () => ({
  useCurrentUser: () => ({
    value: user,
    status: 'success',
    fetchStatus: 'idle',
    updatedAt: Date.now(),
  }),
}));
jest.mock('../../src/ui/hooks/useI18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'en-US' }),
}));
jest.mock('../../src/ui/hooks/useUsernameAvailability', () => ({
  useUsernameAvailability: () => ({ status: 'idle', canSave: false, candidate: '' }),
}));
jest.mock('../../src/ui/icons/Ionicons', () => ({ __esModule: true, default: () => null }));
jest.mock('../../src/ui/screens/ProfileLinksEditor', () => ({ ProfileLinksEditor: () => null }));

import EditProfileFieldScreen from '../../src/ui/screens/EditProfileFieldScreen';
import {
  type SurfaceHeaderContent,
  SurfaceHeaderContext,
} from '../../src/ui/hooks/useSurfaceHeader';

let header: SurfaceHeaderContent | null = null;
const onClose = jest.fn();
const open = (fieldType: string) =>
  render(
    <SurfaceHeaderContext.Provider
      value={{
        setContent: (content) => {
          header = content;
        },
      }}
    >
      <EditProfileFieldScreen fieldType={fieldType as never} onClose={onClose} />
    </SurfaceHeaderContext.Provider>,
  );
const save = () => act(async () => header?.primaryAction?.onPress());

beforeEach(() => {
  jest.clearAllMocks();
  header = null;
  user = { id: 'u1', username: 'ada', locations: [{ id: 'bcn', name: 'Barcelona' }] };
});

describe('the location', () => {
  it.each(['location', 'locations'])('opens the saved places as "%s"', (fieldType) => {
    open(fieldType);
    expect(header?.title).toBe('editProfile.items.locations.title');
    expect(screen.getByRole('textbox', { name: 'editProfile.items.locations.add' })).toBeTruthy();
    expect(screen.getByText('Barcelona')).toBeTruthy();
  });

  it('saves the place typed, whether or not it was added first', async () => {
    open('location');
    fireEvent.change(
      screen.getByLabelText('editProfile.items.locations.add', { selector: 'input' }),
      {
        target: { value: ' Berlin ' },
      },
    );
    await save();

    expect(saveProfile).toHaveBeenCalledWith({
      locations: [
        { id: 'bcn', name: 'Barcelona' },
        { id: expect.any(String), name: 'Berlin' },
      ],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('opens an editor for a field it does not know, never an empty dialog', () => {
  open('headline');
  expect(header?.title).toBe('editProfile.items.displayName.title');
});

it('saves a date of birth once it has its three parts', async () => {
  open('birthday');
  expect(header?.primaryAction?.disabled).toBe(true);
  const choose = (part: string, value: string) =>
    fireEvent.change(screen.getByLabelText(`signup.birthdate.${part}`), { target: { value } });
  choose('year', '1995');
  choose('month', '6');
  expect(header?.primaryAction?.disabled).toBe(true);
  choose('day', '9');
  expect(header?.primaryAction?.disabled).toBe(false);

  await save();
  expect(updateField).toHaveBeenCalledWith('dateOfBirth', '1995-06-09');
});
