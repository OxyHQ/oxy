// Generated from lib/OxyCore/ by scripts/bloom.mjs (bloomc --lib --emit ts); do not edit.
import { String$utf16, UTF16View$codeUnits } from "../../std/Bloom/Core.js";
import { PERSON_NAME_CLASS_RUNS_TEXT, PERSON_NAME_JOINING_RUNS_TEXT, PERSON_NAME_DROPPED_RUNS_TEXT } from "./PersonNameTables.js";
export const PERSON_NAME_LETTER = 1;
export const PERSON_NAME_MARK = 2;
export const PERSON_NAME_GENERIC_MARK = 3;
export const PERSON_NAME_SPACE = 4;
export const PERSON_NAME_APOSTROPHE = 5;
export const PERSON_NAME_SEPARATOR = 6;
export const PERSON_NAME_PERIOD = 7;
export const PERSON_NAME_JOINER = 8;
export const MAX_MARKS_PER_LETTER = 6;
export const MAX_GENERIC_MARKS_PER_LETTER = 3;
function decimalTable(text: string): readonly number[] {
	let out: number[] = [];
	let value = 0;
	let digits = false;
	for (const unit of UTF16View$codeUnits(String$utf16(text))) {
		if (unit >= 48 && unit <= 57) {
			value = value * 10 + (unit - 48);
			digits = true;
		} else {
			if (digits) {
				out.push(value);
				value = 0;
				digits = false;
			}
		}
	}
	if (digits) {
		out.push(value);
	}
	return out;
}
const PERSON_NAME_CLASS_RUNS: readonly number[] = decimalTable(PERSON_NAME_CLASS_RUNS_TEXT);
const PERSON_NAME_JOINING_RUNS: readonly number[] = decimalTable(PERSON_NAME_JOINING_RUNS_TEXT);
const PERSON_NAME_DROPPED_RUNS: readonly number[] = decimalTable(PERSON_NAME_DROPPED_RUNS_TEXT);
function runValue(runs: readonly number[], codePoint: number): number {
	let low = 0;
	let high = Math.trunc(runs.length / 3) - 1;
	while (low <= high) {
		const middle = Math.trunc((low + high) / 2);
		const from = runs[middle * 3]!;
		const to = runs[middle * 3 + 1]!;
		if (codePoint < from) {
			high = middle - 1;
		} else {
			if (codePoint > to) {
				low = middle + 1;
			} else {
				return runs[middle * 3 + 2]!;
			}
		}
	}
	return 0;
}
export function personNameClass(codePoint: number): number {
	return runValue(PERSON_NAME_CLASS_RUNS, codePoint);
}
export function personNameDrops(codePoint: number): boolean {
	return runValue(PERSON_NAME_DROPPED_RUNS, codePoint) === 1;
}
function joinsWords(codePoint: number): boolean {
	return runValue(PERSON_NAME_JOINING_RUNS, codePoint) === 1;
}
export function personNameCodePoints(text: string): readonly number[] {
	const units = UTF16View$codeUnits(String$utf16(text));
	let out: number[] = [];
	let index = 0;
	while (index < units.length) {
		const unit = units[index]!;
		if (unit >= 55296 && unit <= 56319 && index + 1 < units.length) {
			const next = units[index + 1]!;
			if (next >= 56320 && next <= 57343) {
				out.push(65536 + (unit - 55296) * 1024 + (next - 56320));
				index = index + 2;
				continue;
			}
		}
		out.push(unit);
		index = index + 1;
	}
	return out;
}
function isLetterLike(cls: number): boolean {
	return cls === PERSON_NAME_LETTER || cls === PERSON_NAME_MARK || cls === PERSON_NAME_GENERIC_MARK;
}
function isNamePunctuation(cls: number): boolean {
	return cls === PERSON_NAME_APOSTROPHE || cls === PERSON_NAME_SEPARATOR || cls === PERSON_NAME_PERIOD || cls === PERSON_NAME_JOINER;
}
function repairedOnce(codePoints: readonly number[]): readonly number[] {
	let out: number[] = [];
	let lastClass = 0;
	let lastCodePoint = -1;
	let marks = 0;
	let genericMarks = 0;
	for (let index = 0, $t0 = codePoints.length; index < $t0; index++) {
		const codePoint = codePoints[index]!;
		const cls = personNameClass(codePoint);
		const next = index + 1 < codePoints.length ? personNameClass(codePoints[index + 1]!) : -1;
		let kept = codePoint;
		if (cls === PERSON_NAME_MARK || cls === PERSON_NAME_GENERIC_MARK) {
			const generic = cls === PERSON_NAME_GENERIC_MARK;
			const rides = lastClass === PERSON_NAME_LETTER || (lastClass === PERSON_NAME_MARK || lastClass === PERSON_NAME_GENERIC_MARK) && codePoint !== lastCodePoint;
			if (!rides || marks >= MAX_MARKS_PER_LETTER || generic && genericMarks >= MAX_GENERIC_MARKS_PER_LETTER) {
				continue;
			}
			marks = marks + 1;
			if (generic) {
				genericMarks = genericMarks + 1;
			}
		} else {
			marks = 0;
			genericMarks = 0;
			if (cls === PERSON_NAME_JOINER) {
				if (!(isLetterLike(lastClass) && joinsWords(lastCodePoint) && next === PERSON_NAME_LETTER)) {
					continue;
				}
			} else {
				if (cls === PERSON_NAME_SEPARATOR) {
					if (!(isLetterLike(lastClass) && next === PERSON_NAME_LETTER)) {
						kept = 32;
					}
				} else {
					if (cls === PERSON_NAME_PERIOD) {
						if (!(isLetterLike(lastClass) && (next === -1 || next === PERSON_NAME_SPACE || next === PERSON_NAME_LETTER))) {
							kept = 32;
						}
					} else {
						if (cls === PERSON_NAME_APOSTROPHE) {
							const touches = isLetterLike(lastClass) || next === PERSON_NAME_LETTER;
							if (!touches || isNamePunctuation(lastClass) || next !== -1 && isNamePunctuation(next)) {
								kept = 32;
							}
						} else {
							if (cls === 0) {
								kept = 32;
							}
						}
					}
				}
			}
		}
		out.push(kept);
		lastCodePoint = kept;
		lastClass = personNameClass(kept);
	}
	return out;
}
export function personNameRepaired(codePoints: readonly number[]): readonly number[] {
	let current = codePoints;
	for (let $t1 = 0; $t1 < 8; $t1++) {
		const next = repairedOnce(current);
		if (next.length === current.length && next.every(($x0, $i0) => $x0 === current[$i0]!)) {
			return next;
		}
		current = next;
	}
	return current;
}
export function isValidPersonName(raw: string): boolean {
	const codePoints = personNameCodePoints(raw);
	for (const codePoint of codePoints) {
		if (personNameClass(codePoint) === 0) {
			return false;
		}
	}
	const $t2 = repairedOnce(codePoints);
	return $t2.length === codePoints.length && $t2.every(($x1, $i1) => $x1 === codePoints[$i1]!);
}
