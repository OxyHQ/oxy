/**
 * A date of birth: a day, a month and a year, each chosen from its own list.
 *
 * Not a calendar: a calendar is for a day near today, and its one way to
 * another year is a month at a time (1995 was 384 presses away). Here any date
 * is three choices, the year list takes a typed "1995", and nothing opens wider
 * than the control it belongs to. Sign-up and the profile's birthday share it.
 *
 * The value is an ISO calendar date (`YYYY-MM-DD`), or `''` while any of the
 * three is missing.
 */

import type React from 'react';
import { useId, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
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
import { TextFieldLabel } from '@oxy.so/bloom/text-field';
import { MIN_BIRTH_YEAR } from '@oxy.so/contracts/client';
import { useI18n } from '../hooks/useI18n';
import {
  type CalendarDateParts,
  type CalendarDatePart,
  birthDateChoices,
  calendarDateOf,
  calendarPartOrder,
  calendarPartsOf,
  withCalendarPart,
} from '../utils/calendarDate';

export interface BirthDateFieldProps {
  /** The visible label, and the group's accessible name. */
  label: string;
  /** `YYYY-MM-DD`, or `''`. */
  value: string;
  /** The whole date, or `''` while it is incomplete. */
  onChange: (value: string) => void;
  disabled?: boolean;
  /** On the group; each list's trigger adds `-day`, `-month` or `-year`. */
  testID?: string;
}

export const BirthDateField: React.FC<BirthDateFieldProps> = ({
  label,
  value,
  onChange,
  disabled,
  testID,
}) => {
  const { t, locale } = useI18n();
  const labelId = useId();
  // What has been chosen so far: an incomplete date is not a value yet.
  const [draft, setDraft] = useState<CalendarDateParts>(() => calendarPartsOf(value) ?? {});
  const parts = calendarPartsOf(value) ?? draft;
  const order = useMemo(() => calendarPartOrder(locale), [locale]);
  const choices = birthDateChoices(parts, { minYear: MIN_BIRTH_YEAR, today: new Date() }, locale);

  const choose = (part: CalendarDatePart, chosen: string) => {
    const next = withCalendarPart(parts, part, Number(chosen), new Date());
    setDraft(next);
    onChange(calendarDateOf(next));
  };

  return (
    <View style={styles.field} role="group" aria-labelledby={labelId} testID={testID}>
      <TextFieldLabel nativeID={labelId}>{label}</TextFieldLabel>
      <View style={styles.row}>
        {order.map((part) => {
          const name = t(`signup.birthdate.${part}`);
          const chosen = parts[part];
          return (
            <View key={part} style={part === 'month' ? styles.month : styles.number}>
              <Select
                value={chosen === undefined ? undefined : String(chosen)}
                onValueChange={(next) => choose(part, next)}
                disabled={disabled}
              >
                <SelectTrigger label={name} testID={testID ? `${testID}-${part}` : undefined}>
                  <SelectValue placeholder={name} />
                  <SelectIcon />
                </SelectTrigger>
                <SelectContent
                  label={name}
                  items={choices[part]}
                  renderItem={(item) => (
                    <SelectItem value={item.value} label={item.label}>
                      <SelectItemIndicator />
                      <SelectItemText>{item.label}</SelectItemText>
                    </SelectItem>
                  )}
                />
              </Select>
            </View>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  field: { gap: 8 },
  // The widths a month's name and a list's own ("Giorno") need beside the icon.
  // A dialog narrower than the three together puts the last on its own line.
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  number: { flexGrow: 2, flexShrink: 1, flexBasis: 0, minWidth: 98 },
  month: { flexGrow: 3, flexShrink: 1, flexBasis: 0, minWidth: 136 },
});
