import { loadLocale, translate } from '@oxy.so/core';
import { checkUsernameDraft, describeUsernameRefusal } from '../../src/ui/utils/usernamePolicy';

const en = (key: string, vars?: Record<string, string | number>) => translate('en-US', key, vars);
const es = (key: string, vars?: Record<string, string | number>) => translate('es-ES', key, vars);

const reason = (value: string, kind?: 'personal' | 'bot') => {
  const result = checkUsernameDraft(value, en, kind);
  return result.ok ? null : result.error;
};

describe('checkUsernameDraft', () => {
  it('trims a lowercase handle without rewriting a capital', () => {
    expect(checkUsernameDraft('  ada_lovelace ', en)).toEqual({
      ok: true,
      username: 'ada_lovelace',
    });
    expect(reason('Ada_Lovelace')).toBe(
      'Usernames are lowercase. Use lowercase letters, numbers, - and _.',
    );
  });

  it('names the rule each refused handle broke', () => {
    expect(reason('')).toBe('Choose a username.');
    expect(reason('   ')).toBe('Choose a username.');
    expect(reason('ab')).toBe('Use at least 3 characters.');
    expect(reason('a'.repeat(31))).toBe('Use at most 30 characters.');
    expect(reason('hash saah')).toBe("Usernames can't contain spaces. Use - or _ instead.");
    expect(reason('a--b')).toMatch(/^Use only letters, numbers, - and _/);
    expect(reason('-ada')).toMatch(/^Use only letters, numbers, - and _/);
    expect(reason('ada.l')).toMatch(/^Use only letters, numbers, - and _/);
    expect(reason('12345')).toBe("A username can't be only numbers. Add a letter.");
  });

  it('leaves reserved names to the server, which owns the list', () => {
    for (const name of ['admin', 'super-admin', 'allo', 'alia'])
      expect(checkUsernameDraft(name, en)).toEqual({ ok: true, username: name });
  });

  it('holds a bot handle to the bot policy', () => {
    expect(reason('garden', 'bot')).toBe('A bot account’s username must end in “bot”.');
    expect(checkUsernameDraft('gardenbot', en, 'bot')).toEqual({ ok: true, username: 'gardenbot' });
    // The base rule still decides first for a bot: the reason is not "add bot".
    expect(reason('a b', 'bot')).toBe("Usernames can't contain spaces. Use - or _ instead.");
  });

  it('is localized, never the policy English', async () => {
    await loadLocale('es-ES');
    const result = checkUsernameDraft('hash saah', es);
    expect(result).toEqual({
      ok: false,
      error: 'El nombre de usuario no puede tener espacios. Usa - o _ en su lugar.',
    });
  });
});

describe('describeUsernameRefusal', () => {
  const refusal = (message: string) =>
    Object.assign(new Error(message), {
      code: 'BAD_REQUEST',
      status: 400,
      details: { field: 'username' },
    });

  it('words the server policy refusal by the rule it names', () => {
    expect(describeUsernameRefusal({ code: 'USERNAME_NOT_LOWERCASE' }, 'Ada', en)).toBe(
      'Usernames are lowercase. Use lowercase letters, numbers, - and _.',
    );
    expect(describeUsernameRefusal(refusal('Username cannot be only numbers'), '12345', en)).toBe(
      "A username can't be only numbers. Add a letter.",
    );
    expect(
      describeUsernameRefusal(
        refusal('This username is reserved and cannot be registered'),
        'staff',
        en,
      ),
    ).toBe('That username is reserved. Choose another one.');
  });

  it('never names a rule the server did not report', () => {
    expect(describeUsernameRefusal(refusal('A rule this client does not know'), 'ada', en)).toBe(
      "Something you entered isn't valid. Check it and try again.",
    );
  });

  it('leaves every other failure to the caller', () => {
    const other = Object.assign(new Error('Validation failed'), {
      code: 'BAD_REQUEST',
      status: 400,
    });
    expect(describeUsernameRefusal(other, 'ada', en)).toBeNull();
    expect(describeUsernameRefusal(new Error('offline'), 'ada', en)).toBeNull();
  });
});
