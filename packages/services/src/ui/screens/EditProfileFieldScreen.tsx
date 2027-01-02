import React, { useState, useCallback, useMemo } from 'react';
import { View, type TextInputProps, StyleSheet } from 'react-native';
import Ionicons from '../icons/Ionicons';
import type { BaseScreenProps } from '../types/navigation';
import { useTheme } from '@oxy.so/bloom/theme';
import { Button } from '@oxy.so/bloom/button';
import { Text } from '@oxy.so/bloom/typography';
import { TextField, TextFieldInput, TextFieldLabel, TextFieldHint } from '@oxy.so/bloom/text-field';
import { PhoneInput, COUNTRIES, findCountry } from '@oxy.so/bloom/phone-input';
import { Textarea } from '@oxy.so/bloom/textarea';
import { Field } from '@oxy.so/bloom/field';
import {
  Select,
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '@oxy.so/bloom/select';
import {
  PRONOUNS,
  USERNAME_MAX_LENGTH,
  stripDisallowedUsernameCharacters,
} from '@oxy.so/contracts/client';
import { useUsernameAvailability } from '../hooks/useUsernameAvailability';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { BirthDateField } from '../components/BirthDateField';
import type { User } from '@oxy.so/core';
import { CURRENT_USER_STALE_MS } from '../data/account';
import { useI18n } from '../hooks/useI18n';
import { useSurfaceHeader } from '../hooks/useSurfaceHeader';
import { useCurrentUser } from '../hooks/queries/useAccountQueries';
import { type ProfileLocation, useProfileEditing } from '../hooks/useProfileEditing';
import { toast } from '@oxy.so/bloom/toast';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { describeApiError } from '../utils/apiErrorMessage';
import { accountNameInvalidKey, accountNameInvalidMessage, isValidAccountName } from '@oxy.so/core';
import { getLinkTitle, getLinkDescription, linksToListItems } from './linkFormat';
import { ProfileLinksEditor } from './ProfileLinksEditor';
import type { LinkListItem } from './linkFormat';

/**
 * Field types supported by EditProfileFieldScreen
 */
export type ProfileFieldType =
  | 'displayName'
  | 'username'
  | 'bio'
  | 'phone'
  | 'address'
  | 'birthday'
  | 'location'
  | 'locations'
  | 'links'
  | 'pronouns';

/** The editors there are: `location` is another name of the locations list. */
type ProfileEditor = Exclude<ProfileFieldType, 'location'>;
const PROFILE_EDITORS: Record<ProfileFieldType, ProfileEditor> = {
  displayName: 'displayName',
  username: 'username',
  bio: 'bio',
  phone: 'phone',
  address: 'address',
  birthday: 'birthday',
  location: 'locations',
  locations: 'locations',
  links: 'links',
  pronouns: 'pronouns',
};

/**
 * The editor a field opens. Apps open this screen by name with untyped props
 * (`showBottomSheet`), so a field it does not know opens the first editor: a
 * titled sheet with nothing in it is not an answer.
 */
function profileEditorFor(field: unknown): ProfileEditor {
  return typeof field === 'string' && Object.keys(PROFILE_EDITORS).includes(field)
    ? PROFILE_EDITORS[field as ProfileFieldType]
    : 'displayName';
}

/**
 * Field configuration for each field type
 */
interface FieldConfig {
  title: string;
  subtitle?: string;
  fields: Array<{
    key: string;
    label: string;
    placeholder: string;
    type?: 'text' | 'email' | 'textarea';
    validation?: (value: string) => string | undefined;
    inputProps?: Partial<TextInputProps>;
  }>;
  isList?: boolean;
  /** Renders `renderBirthdayPicker` instead of the plain-text `fields`. */
  isDatePicker?: boolean;
}

interface EditProfileFieldScreenProps extends BaseScreenProps {
  /** The field type to edit */
  fieldType?: ProfileFieldType;
}

type EditableListItem = {
  id: string;
  name?: string;
  label?: string;
  url?: string;
  title?: string;
  description?: string;
  image?: string;
  /** A saved place as the server answered it, saved back whole. */
  place?: ProfileLocation;
};

/**
 * Pure seeding function: derives the initial `fieldValues` / `listItems` for a
 * given field type from the active account snapshot. Called ONCE per state via
 * lazy `useState` initializers — never from an effect — so a background re-read
 * of the profile can't wipe in-progress typing. Each editor mounts with a fixed
 * `fieldType`, so the seed is stable for the lifetime of the mount.
 */
function buildInitialProfileState(
  user: User | undefined,
  fieldType: ProfileEditor,
): { fieldValues: Record<string, string>; listItems: EditableListItem[] } {
  if (!user) {
    return { fieldValues: {}, listItems: [] };
  }
  const userData = user;

  if (fieldType === 'locations') {
    const locations = Array.isArray(userData.locations) ? userData.locations : [];
    return {
      fieldValues: {},
      listItems: locations.map((loc, i) => {
        const id = String(loc.id || `location-${i}`);
        const name = String(loc.name || '');
        // When it was saved is the server's to say, not part of the place.
        const { createdAt: _createdAt, updatedAt: _updatedAt, ...place } = loc;
        return { id, name, place: { ...place, id, name } };
      }),
    };
  }

  if (fieldType === 'links') {
    const linksMetadata = Array.isArray(userData.linksMetadata) ? userData.linksMetadata : [];
    const links = Array.isArray(userData.links) ? userData.links : [];
    // Prefer rich link metadata; fall back to the plain links array.
    if (linksMetadata.length > 0) {
      return {
        fieldValues: {},
        listItems: linksMetadata.map((link, i) => ({
          ...link,
          id: String(link.id || `link-${i}`),
          url: String(link.url || ''),
          title: String(link.title || getLinkTitle(String(link.url || ''))),
          description: String(link.description || getLinkDescription(String(link.url || ''))),
        })),
      };
    }
    return {
      fieldValues: {},
      listItems: linksToListItems(links),
    };
  }

  // Scalar fields: seed only the keys this field type edits.
  const fieldValues: Record<string, string> = {};
  switch (fieldType) {
    case 'displayName':
      fieldValues.firstName = String(userData.name?.first || '');
      fieldValues.lastName = String(userData.lastName || userData.name?.last || '');
      break;
    case 'birthday':
      // Seeded from `dateOfBirth` ONLY, never the legacy free-text
      // `birthday` — a structured picker needs a real `YYYY-MM-DD`
      // value to select against, and `birthday` has no guaranteed
      // shape (see its own comment in `db/schema/users.ts`). An
      // account whose `dateOfBirth` is not yet set opens the picker
      // empty rather than seeded with a guess.
      fieldValues.dateOfBirth = String(userData.dateOfBirth || '');
      break;
    case 'address':
      fieldValues.address = String(userData.address || '');
      break;
    case 'pronouns':
      fieldValues.pronouns = userData.pronouns ?? 'unspecified';
      break;
    case 'username':
    case 'bio':
    case 'phone':
      fieldValues[fieldType] = String(userData[fieldType] || '');
      break;
    default:
      break;
  }
  return { fieldValues, listItems: [] };
}

/**
 * EditProfileFieldScreen - A dedicated screen for editing profile fields
 *
 * Navigate to this screen with a fieldType prop to edit that specific field.
 *
 * @example
 * navigate('EditProfileField', { fieldType: 'username' })
 */
const EditProfileFieldScreen: React.FC<EditProfileFieldScreenProps> = (props) => {
  // Editing "my" profile targets the ACTIVE account — writes authenticate as
  // the active session, which IS that account (an org/project/bot when switched,
  // else the personal user) — so the fields start from that account's OWN record
  // (`GET /users/me`). `useOxy().user` can be its public profile, which leaves
  // out everything private (places, phone, address, date of birth): an editor
  // started from it shows them empty, and a list saved from it is a list wiped.
  // Opening re-reads a record that is no longer current, and the fields wait for
  // that too: a place added on another device since must not be saved away.
  const own = useCurrentUser();
  const [openedAt] = useState(Date.now);
  const read = own.updatedAt > openedAt - CURRENT_USER_STALE_MS;
  return (
    <ProfileFieldEditor
      // The fields are seeded at mount, so the record's arrival is a new mount,
      // and so is another account's.
      key={read ? own.value?.id : 'waiting'}
      {...props}
      user={read ? own.value : undefined}
      waiting={
        read
          ? null
          : {
              // Offline, the read waits for the network and fails with nothing.
              error:
                own.status === 'error'
                  ? own.error
                  : own.fetchStatus === 'paused'
                    ? { code: 'NETWORK_ERROR' }
                    : null,
              retry: () => void own.refresh().catch(() => undefined),
            }
      }
    />
  );
};

interface ProfileFieldEditorProps extends EditProfileFieldScreenProps {
  /** The account's own record. */
  user: User | undefined;
  /** Set until that record is read: nothing can be edited, or saved, before. */
  waiting: { error: unknown; retry: () => void } | null;
}

const ProfileFieldEditor: React.FC<ProfileFieldEditorProps> = ({
  goBack,
  onClose,
  fieldType: requestedField,
  user,
  waiting,
}) => {
  const fieldType = profileEditorFor(requestedField);
  const { t } = useI18n();
  const { saveProfile, updateField, isSaving } = useProfileEditing();
  const bloomTheme = useTheme();

  // State for field values — seeded ONCE from the active account snapshot at
  // mount via lazy initializers. See buildInitialProfileState: no effect
  // reseeds these, so a background user-ref swap never wipes typing.
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(
    () => buildInitialProfileState(user, fieldType).fieldValues,
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | undefined>>({});

  // State for list fields (locations, links) — same one-time mount seeding.
  const [listItems, setListItems] = useState<EditableListItem[]>(
    () => buildInitialProfileState(user, fieldType).listItems,
  );
  const [newItemValue, setNewItemValue] = useState('');

  const [phoneCountry, setPhoneCountry] = useState(() => {
    const phone = fieldValues.phone?.replace(/[\s()-]/g, '') || '';
    return (
      [...COUNTRIES]
        .sort((a, b) => b.dial.length - a.dial.length)
        .find((country) => phone.startsWith(`+${country.dial}`))?.iso2 || 'US'
    );
  });
  const phoneDial = findCountry(phoneCountry)?.dial || '1';
  const phoneValue = fieldValues.phone || '';
  const phoneNumber = phoneValue.startsWith(`+${phoneDial}`)
    ? phoneValue.slice(phoneDial.length + 1).trimStart()
    : phoneValue;

  const usernameCheck = useUsernameAvailability(
    fieldValues.username || '',
    fieldType === 'username',
  );

  // The name policy is the account's kind's: an organization a person switched
  // into is named by the title policy, not held to a person's.
  const kind = user?.kind;
  const invalidNameMessage =
    t(`editProfile.items.displayName.${accountNameInvalidKey(kind)}`) ||
    accountNameInvalidMessage(kind);
  // The closed pronoun list, labelled for the picker in the active language.
  const pronounItems = useMemo(
    () =>
      PRONOUNS.map((value) => ({
        value,
        label: t(`editProfile.items.pronouns.options.${value}`) || value,
      })),
    [t],
  );

  // Get field configuration based on fieldType
  const fieldConfig = useMemo((): FieldConfig => {
    switch (fieldType) {
      case 'displayName':
        return {
          title: t('editProfile.items.displayName.title') || 'Display Name',
          subtitle:
            t('editProfile.items.displayName.subtitle') ||
            'This is how your name will appear to others',
          fields: [
            {
              key: 'firstName',
              label: t('editProfile.items.displayName.firstName') || 'First Name',
              placeholder:
                t('editProfile.items.displayName.firstNamePlaceholder') || 'Enter first name',
              validation: (value) =>
                isValidAccountName(value, kind) ? undefined : invalidNameMessage,
            },
            {
              key: 'lastName',
              label: t('editProfile.items.displayName.lastName') || 'Last Name',
              placeholder:
                t('editProfile.items.displayName.lastNamePlaceholder') ||
                'Enter last name (optional)',
              validation: (value) =>
                isValidAccountName(value, kind) ? undefined : invalidNameMessage,
            },
          ],
        };
      case 'username':
        return {
          title: t('editProfile.items.username.title') || 'Username',
          subtitle:
            t('editProfile.items.username.subtitle') || 'Your unique identifier on the platform',
          fields: [
            {
              key: 'username',
              label: t('editProfile.items.username.label') || 'Username',
              placeholder: t('editProfile.items.username.placeholder') || 'Choose a username',
              // `useUsernameAvailability` holds the draft to the policy and
              // blocks saving; a second check here could only disagree.
              inputProps: {
                autoCapitalize: 'none',
                autoCorrect: false,
                autoComplete: 'username',
                maxLength: USERNAME_MAX_LENGTH,
              },
            },
          ],
        };
      case 'bio':
        return {
          title: t('editProfile.items.bio.title') || 'Bio',
          subtitle: t('editProfile.items.bio.subtitle') || 'Tell people a bit about yourself',
          fields: [
            {
              key: 'bio',
              label: t('editProfile.items.bio.label') || 'Bio',
              placeholder:
                t('editProfile.items.bio.placeholder') || 'Tell people about yourself...',
              type: 'textarea',
              inputProps: {
                multiline: true,
                numberOfLines: 6,
                textAlignVertical: 'top',
              },
            },
          ],
        };
      case 'pronouns':
        return {
          title: t('editProfile.items.pronouns.title') || 'Pronouns',
          subtitle: t('editProfile.items.pronouns.subtitle') || 'How people should refer to you',
          fields: [
            {
              key: 'pronouns',
              label: t('editProfile.items.pronouns.label') || 'Pronouns',
              placeholder: '',
            },
          ],
        };
      case 'phone':
        return {
          title: t('editProfile.items.phone.title') || 'Phone Number',
          subtitle: t('editProfile.items.phone.subtitle') || 'Your contact phone number',
          fields: [
            {
              key: 'phone',
              label: t('editProfile.items.phone.label') || 'Phone Number',
              placeholder: t('editProfile.items.phone.placeholder') || 'Enter your phone number',
              inputProps: {
                keyboardType: 'phone-pad',
                autoCapitalize: 'none',
                autoCorrect: false,
              },
            },
          ],
        };
      case 'address':
        return {
          title: t('editProfile.items.address.title') || 'Address',
          subtitle: t('editProfile.items.address.subtitle') || 'Your physical address',
          fields: [
            {
              key: 'address',
              label: t('editProfile.items.address.label') || 'Address',
              placeholder: t('editProfile.items.address.placeholder') || 'Enter your address',
              type: 'textarea',
              inputProps: {
                multiline: true,
                numberOfLines: 3,
                textAlignVertical: 'top',
              },
            },
          ],
        };
      case 'birthday':
        return {
          title: t('editProfile.items.birthday.title') || 'Birthday',
          subtitle: t('editProfile.items.birthday.subtitle') || 'Your date of birth',
          fields: [
            {
              key: 'dateOfBirth',
              label: t('editProfile.items.birthday.label') || 'Birthday',
              placeholder: t('editProfile.items.birthday.placeholder') || 'YYYY-MM-DD',
            },
          ],
          isDatePicker: true,
        };
      case 'locations':
        return {
          title: t('editProfile.items.locations.title') || 'Locations',
          subtitle: t('editProfile.items.locations.subtitle') || "Places you've been or live",
          fields: [],
          isList: true,
        };
      case 'links':
        return {
          title: t('editProfile.items.links.title') || 'Links',
          subtitle:
            t('editProfile.items.links.subtitle') || 'Share your website, social profiles, etc.',
          fields: [],
          isList: true,
        };
    }
  }, [fieldType, t, kind, invalidNameMessage]);

  // Field change handler
  const handleFieldChange = useCallback(
    (key: string, raw: string) => {
      // A username field takes only the characters the policy allows.
      const value = key === 'username' ? stripDisallowedUsernameCharacters(raw) : raw;
      setFieldValues((prev) => ({ ...prev, [key]: value }));
      if (fieldErrors[key]) {
        setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
      }
    },
    [fieldErrors],
  );

  // Validate all fields
  const validateFields = useCallback((): boolean => {
    const errors: Record<string, string | undefined> = {};
    let isValid = true;

    for (const field of fieldConfig.fields) {
      if (field.validation) {
        const error = field.validation(fieldValues[field.key] || '');
        if (error) {
          errors[field.key] = error;
          isValid = false;
        }
      }
    }

    setFieldErrors(errors);
    return isValid;
  }, [fieldConfig.fields, fieldValues]);

  // The list with the location still in the input: typing one and pressing Save
  // saves it, with or without pressing Add first.
  const withTypedLocation = (): EditableListItem[] => {
    const name = newItemValue.trim();
    return name ? [...listItems, { id: `location-${Date.now()}`, name }] : listItems;
  };

  // Add item to list
  const handleAddItem = () => {
    setListItems(withTypedLocation());
    setNewItemValue('');
  };

  // Remove item from list
  const handleRemoveItem = useCallback((id: string) => {
    setListItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Save handler
  const handleSave = async () => {
    if (waiting || isSaving || (fieldType === 'username' && !usernameCheck.canSave)) return;
    if (fieldConfig.isList) {
      let success = false;
      if (fieldType === 'locations') {
        success = await saveProfile({
          // A save replaces the whole list, so each place goes back as it came.
          locations: withTypedLocation().map(
            (item) => item.place ?? { id: item.id, name: String(item.name || '') },
          ),
        });
      } else if (fieldType === 'links') {
        success = await saveProfile({
          linksMetadata: listItems.map((item) => ({
            id: item.id,
            url: String(item.url || ''),
            title: String(item.title || getLinkTitle(String(item.url || ''))),
            description: String(item.description || getLinkDescription(String(item.url || ''))),
            ...(item.image !== undefined && { image: String(item.image) }),
          })),
          links: listItems.map((item) => String(item.url || '')),
        });
      }
      if (success) {
        toast.success(t('common.saved') || 'Saved successfully');
        (onClose || goBack)?.();
      }
    } else {
      if (!validateFields()) return;

      let success = false;
      if (fieldType === 'displayName') {
        success = await saveProfile({
          firstName: fieldValues.firstName,
          lastName: fieldValues.lastName,
        });
      } else {
        const key = fieldConfig.fields[0]?.key;
        if (key) {
          success = await updateField(
            key,
            key === 'username' ? usernameCheck.candidate : fieldValues[key],
          );
        }
      }

      if (success) {
        toast.success(t('common.saved') || 'Saved successfully');
        (onClose || goBack)?.();
      }
    }
  };

  const saveDisabled =
    waiting !== null ||
    isSaving ||
    (fieldType === 'username' && !usernameCheck.canSave) ||
    // Two of a date's three parts are not a date.
    (fieldType === 'birthday' && !fieldValues.dateOfBirth);
  useSurfaceHeader({
    title: fieldConfig.title,
    subtitle: fieldConfig.subtitle,
    primaryAction: {
      label: t('common.save') || 'Save',
      onPress: () => void handleSave(),
      loading: isSaving,
      disabled: saveDisabled,
    },
  });

  // Render a single field input
  const renderField = (field: FieldConfig['fields'][0], index: number) => {
    const error =
      fieldErrors[field.key] ||
      (field.key === 'username'
        ? usernameCheck.status === 'invalid'
          ? usernameCheck.invalid
          : usernameCheck.status === 'taken'
            ? t('accounts.create.username.taken')
            : usernameCheck.status === 'error'
              ? t('accounts.create.username.checkFailed')
              : undefined
        : undefined);

    if (field.key === 'pronouns') {
      const chosen = fieldValues.pronouns || 'unspecified';
      return (
        <Field key={field.key} label={field.label} disabled={isSaving}>
          <Select
            value={chosen}
            disabled={isSaving}
            onValueChange={(value) => handleFieldChange('pronouns', value)}
          >
            <SelectTrigger>
              <SelectValue>
                {() => pronounItems.find((item) => item.value === chosen)?.label ?? chosen}
              </SelectValue>
              <SelectIcon />
            </SelectTrigger>
            <SelectContent
              label={field.label}
              items={pronounItems}
              renderItem={(item) => (
                <SelectItem value={item.value} label={item.label}>
                  <SelectItemIndicator />
                  <SelectItemText>{item.label}</SelectItemText>
                </SelectItem>
              )}
            />
          </Select>
        </Field>
      );
    }
    if (field.key === 'phone') {
      return (
        <PhoneInput
          key={field.key}
          label={field.label}
          placeholder={field.placeholder}
          country={phoneCountry}
          value={phoneNumber}
          disabled={isSaving}
          isInvalid={Boolean(error)}
          hint={error}
          onCountryChange={(iso2, country) => {
            setPhoneCountry(iso2);
            handleFieldChange('phone', phoneNumber.trim() ? `+${country.dial}${phoneNumber}` : '');
          }}
          onValueChange={(value) => {
            const trimmed = value.trim();
            if (trimmed.startsWith('+')) {
              const international = trimmed.replace(/[\s()-]/g, '');
              const country = [...COUNTRIES]
                .sort((a, b) => b.dial.length - a.dial.length)
                .find((candidate) => international.startsWith(`+${candidate.dial}`));
              if (country) setPhoneCountry(country.iso2);
              handleFieldChange('phone', international);
            } else {
              handleFieldChange('phone', trimmed ? `+${phoneDial}${value}` : '');
            }
          }}
        />
      );
    }
    if (field.type === 'textarea') {
      return (
        <Textarea
          key={field.key}
          label={field.label}
          placeholder={field.placeholder}
          value={fieldValues[field.key] || ''}
          onValueChange={(value) => handleFieldChange(field.key, value)}
          rows={field.key === 'bio' ? 6 : 3}
          disabled={isSaving}
          isInvalid={Boolean(error)}
          hint={error}
          autoFocus={index === 0}
        />
      );
    }

    return (
      <Field
        key={field.key}
        label={field.label}
        error={error}
        disabled={isSaving}
        description={
          field.key === 'username'
            ? usernameCheck.status === 'checking'
              ? t('editProfile.items.username.checking')
              : usernameCheck.status === 'available'
                ? t('accounts.create.username.available')
                : t('usernamePolicy.hint')
            : undefined
        }
      >
        <TextField>
          <TextFieldInput
            label={field.label}
            placeholder={field.placeholder}
            value={fieldValues[field.key] || ''}
            onChangeText={(value) => handleFieldChange(field.key, value)}
            isInvalid={Boolean(error)}
            autoFocus={index === 0}
            {...field.inputProps}
          />
        </TextField>
      </Field>
    );
  };

  const renderBirthdayPicker = () => (
    <BirthDateField
      label={fieldConfig.title}
      value={fieldValues.dateOfBirth || ''}
      onChange={(date) => handleFieldChange('dateOfBirth', date)}
      disabled={isSaving}
      testID="profile-birthdate"
    />
  );

  // Links are edited as chips (reorder, add, edit); locations stay a text list.
  const renderListContent = () => {
    if (fieldType === 'links') {
      return (
        <GroupedSection
          title={`${t('editProfile.items.links.yourLinks') || 'Your Links'} (${listItems.length})`}
        >
          <ProfileLinksEditor
            items={listItems as LinkListItem[]}
            onChange={(items) => setListItems(items as EditableListItem[])}
            disabled={isSaving}
          />
        </GroupedSection>
      );
    }

    const addLabel = t('editProfile.items.locations.add') || 'Add Location';
    const listTitle = t('editProfile.items.locations.yourLocations') || 'Your Locations';

    return (
      <>
        <View style={styles.row}>
          <View style={styles.fill}>
            <TextFieldLabel>{addLabel}</TextFieldLabel>
            <TextField disabled={isSaving}>
              <TextFieldInput
                label={addLabel}
                value={newItemValue}
                onChangeText={setNewItemValue}
                autoCapitalize="none"
                autoCorrect={false}
                onSubmitEditing={handleAddItem}
                returnKeyType="done"
              />
            </TextField>
          </View>
          <Button
            onPress={handleAddItem}
            disabled={isSaving || !newItemValue.trim()}
            accessibilityLabel={addLabel}
            icon={<Ionicons name="add" size={20} color={bloomTheme.colors.primaryForeground} />}
            iconOnly
            tone="neutral"
            appearance="outline"
          />
        </View>

        {fieldType === 'locations' && listItems.length > 0 && (
          <GroupedSection title={`${listTitle} (${listItems.length})`}>
            {listItems.map((item) => (
              <GroupedSectionItem
                key={item.id}
                title={String(item.name)}
                rightElement={
                  <Button
                    onPress={() => handleRemoveItem(item.id)}
                    disabled={isSaving}
                    accessibilityLabel={`${t('common.remove') || 'Remove'} ${String(item.name)}`}
                    icon={
                      <Ionicons name="trash-outline" size={18} color={bloomTheme.colors.negative} />
                    }
                    iconOnly
                    tone="danger"
                    appearance="plain"
                  />
                }
              />
            ))}
          </GroupedSection>
        )}
      </>
    );
  };

  if (waiting) {
    return (
      <View style={styles.container}>
        {waiting.error ? (
          <>
            <Text accessibilityRole="alert" style={{ color: bloomTheme.colors.negative }}>
              {describeApiError(waiting.error, t)}
            </Text>
            <Button appearance="outline" tone="neutral" onPress={waiting.retry}>
              {t('common.retry')}
            </Button>
          </>
        ) : (
          <Skeleton.Box width="100%" height={48} borderRadius={12} />
        )}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={{ gap: 20 }}>
        {fieldConfig.isList
          ? renderListContent()
          : fieldConfig.isDatePicker
            ? renderBirthdayPicker()
            : fieldConfig.fields.map(renderField)}
        {fieldType === 'username' && (
          <View style={{ gap: 12 }}>
            {usernameCheck.status === 'error' && (
              <Button appearance="plain" tone="neutral" onPress={usernameCheck.retry}>
                {t('common.retry')}
              </Button>
            )}
            <TextFieldHint>{t('editProfile.items.username.changeHint')}</TextFieldHint>
          </View>
        )}
      </View>
    </View>
  );
};

export default React.memo(EditProfileFieldScreen);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fill: { flexGrow: 1, flexShrink: 1, flexBasis: '0%' },
  container: { gap: 24, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32 },
});
