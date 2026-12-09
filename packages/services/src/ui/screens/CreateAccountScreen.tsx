import type React from 'react';
import type { OrganizationType } from '@oxy.so/contracts';
import { OrganizationDirectorySearch } from '../components/organizations/OrganizationDirectorySearch';
import { OrganizationTypePicker } from '../components/organizations/OrganizationTypePicker';
import { useState, useCallback, useRef, useEffect } from 'react';
import { Linking, View, ActivityIndicator } from 'react-native';
import Ionicons from '../icons/Ionicons';
import type { AccountCategoryId, AccountKind, CreateAccountInput } from '@oxy.so/core';
import {
  accountNameInvalidKey,
  accountNameInvalidMessage,
  accountNameMaxLength,
  isValidAccountName,
} from '@oxy.so/core';
import {
  applyBotUsernameSuffix,
  stripDisallowedUsernameCharacters,
  USERNAME_MAX_LENGTH,
} from '@oxy.so/contracts/client';
import type { BaseScreenProps } from '../types/navigation';
import { useI18n } from '../hooks/useI18n';
import { useSurfaceHeader } from '../hooks/useSurfaceHeader';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Button } from '@oxy.so/bloom/button';
import { TextField, TextFieldInput } from '@oxy.so/bloom/text-field';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { useOxy } from '../context/oxyRuntimeContext';
import { AccountCategoriesSection } from '../components/accountSettings/AccountCategoriesSection';
import { toast } from '@oxy.so/bloom/toast';
import { describeApiError } from '../utils/apiErrorMessage';
import { checkUsernameDraft, describeUsernameRefusal } from '../utils/usernamePolicy';
import { createTokenStyles } from '@oxy.so/bloom/theme';

type UsernameStatus = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';

/**
 * Kind of account this screen can create.
 *
 * A strict subset of what `POST /accounts` accepts, not `Exclude<AccountKind,
 * 'personal'>`: this screen CREATES AND ENTERS in one gesture, so it can only
 * offer kinds an operator may switch into — `isOperatorSwitchTargetKind` is the
 * same predicate the server enforces on `POST /accounts/:id/switch`.
 *
 * So `channel` is absent here even though `POST /accounts` accepts it from any
 * signed-in caller: a channel is a content identity nobody occupies, and
 * offering it would create the account and then fail the switch. The reason is
 * this screen's own shape, NOT a rule about who may create a channel — that rule
 * changed once already, and a comment tied to it would now be false.
 *
 * Spelling the subset out here is what keeps a newly-added kind from silently
 * inheriting the `project` label in {@link kindLabel}'s fallback.
 */
type CreatableAccountKind = Extract<AccountKind, 'organization' | 'project' | 'bot'>;

const DEBOUNCE_MS = 400;
const BIO_MAX = 160;

interface KindOption {
  value: CreatableAccountKind;
  icon: React.ComponentProps<typeof Ionicons>['name'];
}

// The creatable account kinds, matching the API `createAccountSchema` enum.
// Order places the most common choice (a project / persona) first.
const KIND_OPTIONS: KindOption[] = [
  { value: 'project', icon: 'cube-outline' },
  { value: 'organization', icon: 'business-outline' },
  { value: 'bot', icon: 'hardware-chip-outline' },
];

const kindLabel = (
  t: (key: string, vars?: Record<string, string | number>) => string,
  kind: CreatableAccountKind,
): string => {
  switch (kind) {
    case 'organization':
      return t('accounts.kinds.organization.label') || 'Organization';
    case 'bot':
      return t('accounts.kinds.bot.label') || 'Bot';
    default:
      return t('accounts.kinds.project.label') || 'Project';
  }
};

const kindDescription = (
  t: (key: string, vars?: Record<string, string | number>) => string,
  kind: CreatableAccountKind,
): string => {
  switch (kind) {
    case 'organization':
      return t('accounts.kinds.organization.description') || 'A shared team account with members';
    case 'bot':
      return (
        t('accounts.kinds.bot.description') || 'A programmatic account with service credentials'
      );
    default:
      return t('accounts.kinds.project.description') || 'A separate account you control';
  }
};

/**
 * Create a new account in the unified account graph (an organization, project,
 * or bot). The caller becomes its owner. Optionally nested under a parent
 * account via the `parentAccountId` prop. NOT the cryptographic Commons/DID
 * "identity" — that is a separate concept.
 */
const CreateAccountScreen: React.FC<BaseScreenProps> = ({ onClose, goBack, parentAccountId }) => {
  const styles = useStyles();
  const bloomTheme = useTheme();
  const { oxyServices, createAccount, switchToAccount, user, canUsePrivateApi } = useOxy();
  const { t } = useI18n();

  const parentId = typeof parentAccountId === 'string' ? parentAccountId : undefined;

  const [kind, setKind] = useState<CreatableAccountKind>('project');
  const [organizationType, setOrganizationType] = useState<OrganizationType>('business');
  const [newOrganization, setNewOrganization] = useState(false);
  const findingOrganization = kind === 'organization' && !newOrganization;
  useSurfaceHeader({
    title: t(findingOrganization ? 'organizationDirectory.title' : 'accounts.create.title'),
    subtitle: t(
      findingOrganization ? 'organizationDirectory.searchHint' : 'accounts.create.subtitle',
    ),
  });
  /**
   * ORDER IS THE DATA: index 0 is the primary category. Selecting appends,
   * de-selecting removes, and neither sorts — so the list the user assembles is
   * the list that is sent, and the first one they picked stays the primary.
   */
  const [accountCategories, setAccountCategories] = useState<AccountCategoryId[]>([]);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [displayNameError, setDisplayNameError] = useState('');
  const [bio, setBio] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<UsernameStatus>('idle');
  const [usernameMessage, setUsernameMessage] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const usernameCheckSeqRef = useRef(0);

  useEffect(
    () => () => {
      usernameCheckSeqRef.current += 1;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    },
    [],
  );

  // Debounced username availability check
  //
  // The kind is a PARAMETER, not a read of the `kind` state: this runs from the
  // username field and from the type selector, and the selector's own `setKind`
  // has not landed yet when it calls. Reading the state here would validate the
  // previously chosen kind — an off-by-one that shows "available" for a bot
  // handle `POST /accounts` will refuse.
  const checkUsername = useCallback(
    (value: string, forKind: CreatableAccountKind) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      const seq = ++usernameCheckSeqRef.current;

      if (!value) {
        setUsernameStatus('idle');
        setUsernameMessage('');
        return;
      }

      // The ONE policy, from `@oxy.so/contracts`, for the kind being created
      // (`POST /accounts` holds it to the same one), worded by the rule that
      // failed: telling somebody who typed `a--b` to append `bot` sends them to
      // be refused a second time.
      const checked = checkUsernameDraft(value, t, forKind);
      if (!checked.ok) {
        setUsernameStatus('invalid');
        setUsernameMessage(checked.error);
        return;
      }

      setUsernameStatus('checking');
      setUsernameMessage('');

      debounceTimerRef.current = setTimeout(async () => {
        try {
          const result = await oxyServices.auth.checkUsername(value);
          if (seq !== usernameCheckSeqRef.current) return;
          setUsernameStatus(result.available ? 'available' : 'taken');
          // The server's `message` is English; the copy is ours.
          setUsernameMessage(
            result.available
              ? t('accounts.create.username.available')
              : t('accounts.create.username.taken'),
          );
        } catch (error) {
          if (seq !== usernameCheckSeqRef.current) return;
          // A name the server itself refuses (reserved) is a rule to follow,
          // not a failed check: say which rule, as the format check does.
          const reason = describeUsernameRefusal(error, value, t);
          setUsernameStatus(reason === null ? 'idle' : 'invalid');
          setUsernameMessage(reason ?? t('accounts.create.username.checkFailed'));
        }
      }, DEBOUNCE_MS);
    },
    [oxyServices, t],
  );

  const handleUsernameChange = useCallback(
    (value: string) => {
      // Filters characters the policy forbids, and nothing else. It no longer
      // lower-cases: `MyBot` is stored as `MyBot`, and uniqueness is decided
      // case-insensitively by the database index rather than by rewriting what
      // somebody typed. It does NOT label a bot handle either — appending `bot` to
      // every keystroke would fight the person typing `mybot` one letter at a time.
      const cleaned = stripDisallowedUsernameCharacters(value);
      setUsername(cleaned);
      checkUsername(cleaned, kind);
    },
    [checkUsername, kind],
  );

  /**
   * Choosing the account type re-decides the handle, because the policy differs
   * by kind: a `bot` handle must end in `bot`.
   *
   * Picking "Bot" LABELS what has been typed so far — visibly, in the field,
   * before anything is submitted, and still editable. That is a proposal, not the
   * silent rename the policy exists to prevent: the alternative is a field that
   * says "invalid" and leaves the person to guess the rule from a sentence. It
   * only ever adds the label, and only when moving to `bot` — moving away leaves
   * the name alone, since the label is not forbidden to anybody else.
   */
  const handleKindChange = useCallback(
    (nextKind: CreatableAccountKind) => {
      setKind(nextKind);
      setNewOrganization(false);
      if (!username) return;
      const proposed = nextKind === 'bot' ? applyBotUsernameSuffix(username) : username;
      setUsername(proposed);
      checkUsername(proposed, nextKind);
    },
    [checkUsername, username],
  );

  const handleDisplayNameChange = useCallback(
    (value: string) => {
      setDisplayName(value);
      const trimmed = value.trim();
      if (!trimmed) {
        setDisplayNameError('');
        return;
      }
      setDisplayNameError(
        isValidAccountName(trimmed, kind)
          ? ''
          : t(`accounts.create.displayName.${accountNameInvalidKey(kind)}`) ||
              accountNameInvalidMessage(kind),
      );
    },
    [kind, t],
  );

  const canCreate =
    canUsePrivateApi &&
    usernameStatus === 'available' &&
    displayName.trim().length > 0 &&
    !displayNameError &&
    !isCreating &&
    (kind !== 'organization' || newOrganization);

  const handleCreate = useCallback(async () => {
    if (!canCreate) return;

    setIsCreating(true);
    try {
      const input: CreateAccountInput = {
        kind,
        ...(kind === 'organization' ? { organizationType } : {}),
        username,
        name: { displayName: displayName.trim() },
        bio: bio.trim() || undefined,
        // Sent in the user's own order, or omitted entirely when empty — the
        // API distinguishes "no categories" from "not stated" only by absence.
        ...(accountCategories.length > 0 ? { accountCategories } : null),
        ...(parentId ? { parentAccountId: parentId } : null),
      };
      const account = await createAccount(input);

      toast.success(t('accounts.create.toasts.success') || 'Account created');

      // Switch INTO the new account (real-session switch — the whole app becomes
      // it). Best-effort: creation already succeeded, so a switch hiccup should
      // not surface as a create failure.
      //
      // That trade holds for a TRANSIENT failure and only for one. A kind the
      // server refuses outright fails DETERMINISTICALLY — `/switch` answers 403
      // every time, never sometimes — and this swallow would turn it into a
      // created account, no switch, and no error anywhere. Which is why
      // `CreatableAccountKind` above is a subset of what `POST /accounts`
      // accepts rather than of what it rejects.
      if (account.accountId) {
        await switchToAccount(account.accountId).catch(() => undefined);
      }

      onClose?.();
    } catch (error) {
      toast.error(
        describeUsernameRefusal(error, username, t) ??
          describeApiError(error, t, t('accounts.create.toasts.failed')),
      );
    } finally {
      setIsCreating(false);
    }
  }, [
    canCreate,
    kind,
    organizationType,
    accountCategories,
    username,
    displayName,
    bio,
    parentId,
    createAccount,
    switchToAccount,
    onClose,
    t,
  ]);

  // Status icon + color shown alongside the username field message
  const usernameIsInvalid = usernameStatus === 'taken' || usernameStatus === 'invalid';
  const statusColor =
    usernameStatus === 'available'
      ? bloomTheme.colors.success
      : usernameIsInvalid
        ? bloomTheme.colors.negative
        : bloomTheme.colors.textSecondary;

  const title = t('accounts.create.title') || 'Create account';

  return (
    <View style={styles.container}>
      {user?.kind === 'personal' && !parentId ? (
        <GroupedSection title={t('supervision.title')}>
          <GroupedSectionItem
            title={t('supervision.setupOwn')}
            description={t('supervision.setupOwnDescription')}
            // Supervision is the Bloom account center's (`ui/OxyAccountCenter`); this React screen opens its page on the web.
            onPress={() => void Linking.openURL('https://accounts.oxy.so/family')}
          />
        </GroupedSection>
      ) : null}
      {/* Account type — canonical grouped selection rows (checkmark on the chosen one) */}
      <GroupedSection title={t('accounts.create.typeSection') || 'Account type'}>
        {KIND_OPTIONS.map((option) => {
          const selected = option.value === kind;
          return (
            <GroupedSectionItem
              key={option.value}
              icon={
                <Ionicons
                  name={option.icon}
                  size={22}
                  color={selected ? bloomTheme.colors.primary : bloomTheme.colors.icon}
                />
              }
              title={kindLabel(t, option.value)}
              description={kindDescription(t, option.value)}
              onPress={() => handleKindChange(option.value)}
              showChevron={false}
              rightElement={
                selected ? (
                  <Ionicons name="checkmark-circle" size={20} color={bloomTheme.colors.primary} />
                ) : undefined
              }
              accessibilityLabel={kindLabel(t, option.value)}
            />
          );
        })}
      </GroupedSection>

      {kind === 'organization' && !newOrganization ? (
        <OrganizationDirectorySearch
          key={user?.id}
          onCreateAccount={(name, type) => {
            handleDisplayNameChange(name);
            setOrganizationType(type);
            setNewOrganization(true);
          }}
        />
      ) : (
        <>
          {kind === 'organization' ? (
            <>
              <Button appearance="outline" onPress={() => setNewOrganization(false)}>
                {t('organizationDirectory.back')}
              </Button>
              <OrganizationTypePicker
                value={organizationType}
                onChange={setOrganizationType}
                disabled={isCreating}
              />
            </>
          ) : null}
          {/* Categories — the same editor the account's settings use: what is
          chosen, in order (the first is the primary), and the vocabulary to add
          from. */}
          <AccountCategoriesSection
            value={accountCategories}
            onChange={setAccountCategories}
            disabled={isCreating}
          />

          {/* Details — a grouped section card hosting the form fields */}
          <GroupedSection title={t('accounts.create.detailsSection') || 'Details'}>
            <View style={styles.stack}>
              {/* Username */}
              <View style={styles.stack2}>
                <TextField isInvalid={usernameIsInvalid}>
                  <TextFieldInput
                    floatingLabel
                    label={t('accounts.create.username.label') || 'Username'}
                    value={username}
                    onChangeText={handleUsernameChange}
                    isInvalid={usernameIsInvalid}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    maxLength={USERNAME_MAX_LENGTH}
                  />
                </TextField>
                {usernameStatus === 'checking' || usernameMessage ? (
                  <View style={styles.row}>
                    {usernameStatus === 'checking' ? (
                      <ActivityIndicator size="small" color={bloomTheme.colors.primary} />
                    ) : usernameStatus === 'available' ? (
                      <Ionicons
                        name="checkmark-circle"
                        size={16}
                        color={bloomTheme.colors.success}
                      />
                    ) : usernameIsInvalid ? (
                      <Ionicons name="alert-circle" size={16} color={bloomTheme.colors.negative} />
                    ) : null}
                    {usernameMessage ? (
                      <Text style={[styles.text, { color: statusColor }]}>{usernameMessage}</Text>
                    ) : null}
                  </View>
                ) : null}
              </View>

              {/* Display Name */}
              <View style={styles.stack3}>
                <TextField isInvalid={Boolean(displayNameError)}>
                  <TextFieldInput
                    floatingLabel
                    label={t('accounts.create.displayName.label') || 'Display name'}
                    value={displayName}
                    onChangeText={handleDisplayNameChange}
                    isInvalid={Boolean(displayNameError)}
                    maxLength={accountNameMaxLength(kind)}
                  />
                </TextField>
                {displayNameError ? (
                  <Text style={styles.fieldError}>{displayNameError}</Text>
                ) : null}
              </View>

              {/* Bio */}
              <View style={styles.stack3}>
                <TextField>
                  <TextFieldInput
                    floatingLabel
                    label={t('accounts.create.bio.label') || 'Bio (optional)'}
                    value={bio}
                    onChangeText={setBio}
                    maxLength={BIO_MAX}
                    multiline
                    numberOfLines={3}
                    textAlignVertical="top"
                  />
                </TextField>
                <Text style={styles.mutedText}>
                  {bio.length}/{BIO_MAX}
                </Text>
              </View>
            </View>
          </GroupedSection>

          {/* Create Button */}
          <Button
            appearance="solid"
            tone="accent"
            onPress={handleCreate}
            disabled={!canCreate}
            loading={isCreating}
            accessibilityLabel={title}
            style={styles.button}
          >
            {title}
          </Button>
        </>
      )}
    </View>
  );
};

export default CreateAccountScreen;

const useStyles = createTokenStyles((t) => ({
  container: { gap: 16, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32 },
  stack: { gap: 16, padding: 16 },
  stack2: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 4 },
  text: { fontSize: 11, lineHeight: 14, fontWeight: 400 },
  stack3: { gap: 4 },
  // A field error, in Bloom's error role.
  fieldError: {
    paddingHorizontal: 4,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: 400,
    color: t.destructive,
  },
  mutedText: {
    paddingHorizontal: 4,
    textAlign: 'right',
    fontSize: 11,
    color: t.mutedForeground,
    lineHeight: 14,
    fontWeight: 400,
  },
  button: { width: '100%' },
}));
