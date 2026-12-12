import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanDisplayName, isValidDisplayName, MAX_DISPLAY_NAME_LENGTH } from '../personName';

/**
 * Real names, in many scripts and shapes. Every one must pass as typed, and a clean must leave
 * it exactly as it is.
 */
const REAL_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['Ada Lovelace', 'English'],
  ["Renée O'Brien", 'accent and apostrophe'],
  ['Conan O’Brien', 'typographic apostrophe'],
  ['Jean-Luc Picard', 'hyphen'],
  ['Mary-Kate Olsen-Smith', 'two hyphens'],
  ['J. R. R. Tolkien', 'initials'],
  ['J.R.R. Tolkien', 'joined initials'],
  ['Martin Luther King Jr.', 'suffix with a period'],
  ['Dr. Ana María Pérez', 'title, Spanish'],
  ["N'Golo Kanté", 'apostrophe after one letter'],
  ["Ma'ayan", 'Hebrew name in Latin'],
  ["'Abd al-Rahman", 'leading apostrophe'],
  ["James'", 'trailing apostrophe'],
  ['François Müller-Lüdenscheidt', 'French / German'],
  ['Łukasz Żółć', 'Polish'],
  ['Søren Kierkegaard', 'Danish'],
  ['Þórunn Ásgeirsdóttir', 'Icelandic'],
  ['Nguyễn Thị Minh Khai', 'Vietnamese'],
  ['Nguyễn', 'Vietnamese, decomposed'],
  ['Çağlar Söyüncü', 'Turkish'],
  ['Adaeze Ọbịageli', 'Igbo dots below'],
  ['Ɓello Ɗanjuma', 'Hausa hooked letters'],
  ['Kwame Ɔsɛi', 'Akan open vowels'],
  ['Kaʻiulani', 'Hawaiian ʻokina'],
  ['Марʼяна', 'Ukrainian apostrophe U+02BC'],
  ["Мар'яна Коваленко", 'Ukrainian with ASCII apostrophe'],
  ['Владимир Петров', 'Russian'],
  ['Ὀδυσσεύς', 'polytonic Greek'],
  ['Αριστοτέλης', 'Greek'],
  ['Գևորգ Աբովյան', 'Armenian with և'],
  ['დავით აღმაშენებელი', 'Georgian'],
  ['אברהם כהן', 'Hebrew'],
  ['אברמסקי־קרוננברג', 'Hebrew maqaf'],
  ['מֹשֶׁה', 'Hebrew with points'],
  ['محمد علي', 'Arabic'],
  ['مُحَمَّد', 'Arabic with harakat'],
  ['محمد‌رضا', 'Persian with ZWNJ'],
  ['ޢަލީ', 'Thaana'],
  ['नरेंद्र मोदी', 'Hindi'],
  ['শেখ হাসিনা', 'Bengali'],
  ['ਗੁਰਪ੍ਰੀਤ', 'Gurmukhi'],
  ['અમિત', 'Gujarati'],
  ['ଓଡ଼ିଆ', 'Odia'],
  ['தமிழ்செல்வி', 'Tamil'],
  ['శ్రీనివాస్', 'Telugu'],
  ['ಕನ್ನಡ', 'Kannada'],
  ['ഉണ്ണികൃഷ്ണൻ', 'Malayalam'],
  ['ශ්‍රී ලංකා', 'Sinhala with ZWJ'],
  ['สมชาย ใจดี', 'Thai'],
  ['คำแก้ว', 'Thai sara am'],
  ['ສົມພອນ', 'Lao'],
  ['ໜ້ອຍ', 'Lao ho no'],
  ['བསྟན་འཛིན', 'Tibetan'],
  ['ကျော်ကျော်', 'Burmese'],
  ['မြှို့', 'Burmese with five marks'],
  ['សុខា', 'Khmer'],
  ['ᠮᠣᠩᠭᠣᠯ', 'Mongolian'],
  ['አበበ ቢቂላ', 'Amharic'],
  ['ᏔᎳ', 'Cherokee'],
  ['Сәрсенбай', 'Kazakh Cyrillic'],
  ['山田太郎', 'Japanese kanji'],
  ['佐々木 健太', 'kanji iteration mark'],
  ['ジョージ・ルーカス', 'katakana with ー and ・'],
  ['金子みすゞ', 'hiragana iteration mark'],
  ['お坐・エガード', 'katakana middle dot'],
  ['王小明', 'Chinese'],
  ['山田\u3000太郎', 'ideographic space'],
  ['김민준', 'Korean'],
  ['Codeur·euses', 'French middle dot'],
  ['འོད་ཟེར', 'Tibetan tsheg'],
  ['Ada\u00a0Lovelace', 'no-break space'],
  ['Henry VIII', 'Roman numerals in letters'],
  ['', 'empty clears the name'],
];

/** Names a person may not take. Each must be refused as typed. */
const SPAM_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ (Ben Royce)', 'the owner’s example'],
  ['ᶜʸⁿⁱᶜⁱˢᵐ', 'modifier / superscript letters'],
  ['Ben²', 'superscript digit'],
  ['𝓑𝓮𝓷', 'mathematical script'],
  ['𝐁𝐞𝐧', 'mathematical bold'],
  ['ℌ𝔢𝔩𝔩𝔬', 'Fraktur'],
  ['Ｂｅｎ', 'fullwidth'],
  ['ᴀʙᴄ', 'small capitals'],
  ['ⓑⓔⓝ', 'circled letters'],
  ['🅱️en', 'negative squared letter'],
  ['B̶e̶n̶', 'strikethrough overlay'],
  ['B̲e̲n̲', 'underline marks'],
  ['Z̷̢̛̖a̴l̵g̸o̶', 'zalgo'],
  ['Zá́́́', 'four generic marks on one letter'],
  ['Bq\u0301\u0300\u0302n', 'three generic marks on one letter'],
  ['ส้้้้้้้', 'Thai tone mark repeated'],
  ['nixCraft 🐧', 'emoji'],
  ['Ben 👨‍👩‍👧', 'ZWJ emoji sequence'],
  ['Ben‍Royce', 'ZWJ between Latin letters'],
  ['A​na', 'zero-width space'],
  ['Ana‮ evil', 'bidi override'],
  ['Ana️', 'variation selector'],
  ['ㅤ', 'Hangul filler (invisible)'],
  ['Agent007', 'digits'],
  ['José 2024', 'digits after a name'],
  ['★ Ana ★', 'symbols'],
  ['卐 Bob', 'swastika ideograph'],
  ['Ana (she/her)', 'brackets and slash'],
  ['Ana_Bee', 'underscore'],
  ['Ana | Dev', 'pipe'],
  [':bongoCat: Bob', 'shortcode emoji'],
  ['Anne - Marie', 'unflanked hyphen'],
  ['-Ana', 'leading hyphen'],
  ['Ana-', 'trailing hyphen'],
  ['Ana--Bee', 'double hyphen'],
  ['Jean–Luc', 'en dash'],
  ['...', 'periods alone'],
  ['Ana..', 'double period'],
  ['.Ana', 'leading period'],
  ["''", 'apostrophes alone'],
  ["Ana''Bee", 'double apostrophe'],
  ['Roberto ·', 'trailing ornament dot'],
  ['Ada\tLovelace', 'tab'],
  ['Ada\nLovelace', 'line break'],
  ['ᚠᚢᚦ', 'Runic'],
  ['𓂀 Ana', 'Egyptian hieroglyph'],
  ['Miguel de Icaza ᯅ', 'Batak letter as decoration'],
  ['ꨄ Ana', 'Cham letter as decoration'],
  ['ᰔᩚ Ana', 'Lepcha letter as decoration'],
  ['Ana ꕥ', 'Vai letter as decoration'],
  ['ﬁona', 'ligature'],
  ['ª', 'feminine ordinal'],
  ['<b>Ada</b>', 'markup'],
  ['Ana™', 'trademark'],
];

describe('isValidDisplayName (a person’s name)', () => {
  it.each(REAL_NAMES)('accepts %p (%s)', (name) => {
    expect(isValidDisplayName(name)).toBe(true);
  });

  it.each(SPAM_NAMES)('refuses %p (%s)', (name) => {
    expect(isValidDisplayName(name)).toBe(false);
  });
});

describe('cleanDisplayName (a synced or stored name)', () => {
  // Every name but the empty one and the two whose wide spaces a clean folds to ' '.
  it.each(REAL_NAMES.filter(([name]) => name !== '' && !/[\u00a0\u3000]/.test(name)))(
    'leaves the real name %p (%s) as it is, in NFC',
    (name) => {
      expect(cleanDisplayName(name)).toBe(name.normalize('NFC'));
    },
  );

  it.each([
    ['⏩︎VOTE⏪︎ ᶜʸⁿⁱᶜⁱˢᵐ⁼ᵃᶜᶜᵉᵖᵗᵃⁿᶜᵉ (Ben Royce)', 'VOTE cynicism acceptance Ben Royce'],
    ['ᶜʸⁿⁱᶜⁱˢᵐ', 'cynicism'],
    ['ʰᵉˡˡᵒ', 'hello'],
    ['𝓑𝓮𝓷 𝓡𝓸𝔂𝓬𝓮', 'Ben Royce'],
    ['𝐁𝐞𝐧', 'Ben'],
    ['ℌ𝔢𝔩𝔩𝔬', 'Hello'],
    ['Ｂｅｎ\u3000Ｒｏｙｃｅ', 'Ben Royce'],
    ['ｼﾞｮｰｼﾞ', 'ジョージ'],
    ['ᴀʙᴄ ᴅᴇꜰ', 'abc def'],
    ['ⓑⓔⓝ', 'ben'],
    ['🅱️en', 'Ben'],
    ['B̶e̶n̶', 'Ben'],
    ['B̲e̲n̲', 'Ben'],
    ['ส้้้้้้้', 'ส้'],
    ['nixCraft 🐧', 'nixCraft'],
    ['Ben 👨‍👩‍👧', 'Ben'],
    ['Ben🐧Royce', 'Ben Royce'],
    ['Ben‍Royce', 'BenRoyce'],
    ['A​na', 'Ana'],
    ['Ana‮ evil', 'Ana evil'],
    ['Ana️', 'Ana'],
    ['ㅤ', ''],
    ['José 2024', 'José'],
    ['★ Ana ★', 'Ana'],
    ['卐 Bob', 'Bob'],
    ['Ana (she/her)', 'Ana she her'],
    ['Ana_Bee', 'Ana Bee'],
    [':bongoCat: Bob :blobcat:', 'Bob'],
    ['Anne - Marie', 'Anne Marie'],
    ['-Ana-', 'Ana'],
    ['Ana--Bee', 'Ana Bee'],
    ['Jean–Luc', 'Jean-Luc'],
    ['O‘Brien', 'O’Brien'],
    ['D`Angelo', 'D’Angelo'],
    ['Mr. ...', 'Mr.'],
    ['...', ''],
    ["''", ''],
    ['Michał rysiek Woźniak ·', 'Michał rysiek Woźniak'],
    ['Ada\tLovelace', 'Ada Lovelace'],
    ['Ada\n\nLovelace', 'Ada Lovelace'],
    ['ﬁona', 'fiona'],
    ['Henry Ⅷ', 'Henry VIII'],
    ['Ana™', 'Ana'],
    ['🔥🔥🔥', ''],
    ['<b>Ada</b>', 'b Ada b'],
    ['snoᴉɹǝsuǝzᴉʇᴉɔ', 'snoiɹǝsuǝziʇiɔ'],
    ['meᴎtalhead', 'mentalhead'],
    ['εκᴧεκτικός', 'εκλεκτικός'],
    ['ᵖʳᵒᵍʳᵉˢˢᶦᵛᵉ', 'progressive'],
    ['º狐狐 º', '狐狐'],
    ['José Mª Reynés', 'José Ma Reynés'],
    ['Ana ㅇㅅㅇ', 'Ana'],
    ['B̷̻̠͊͛̀̽e̷͈̪̮̙͋͌̈́n̵̢̲̥̳̔', 'B̻̠e͈̪n̢̥'],
    ['Miguel de Icaza ᯅ', 'Miguel de Icaza'],
    ['ꨄ︎ Ana ꨄ︎', 'Ana'],
  ])('cleans %p to %p', (raw, clean) => {
    expect(cleanDisplayName(raw)).toBe(clean);
  });

  it('caps the length without cutting a surrogate pair', () => {
    const long = '𠀀'.repeat(60);
    const cleaned = cleanDisplayName(long);
    expect(cleaned.length).toBeLessThanOrEqual(MAX_DISPLAY_NAME_LENGTH);
    expect(isValidDisplayName(cleaned)).toBe(true);
    expect(cleanDisplayName(`${'a'.repeat(79)}-b`)).toBe('a'.repeat(79));
  });

  it('always returns a valid name, and cleaning twice changes nothing', () => {
    // A seeded walk over the code space, weighted towards the blocks spam comes from.
    let seed = 42;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pools: ReadonlyArray<readonly [number, number]> = [
      [0x20, 0x7e],
      [0xa0, 0x2af],
      [0x2b0, 0x36f],
      [0x1d00, 0x1dff],
      [0x2000, 0x2bff],
      [0x3000, 0x30ff],
      [0xfe00, 0xff9f],
      [0x1d400, 0x1d7ff],
      [0x1f100, 0x1faff],
      [0x0e00, 0x0eff],
      [0x0900, 0x0dff],
      [0x0590, 0x06ff],
      [0x0, 0x10ffff],
    ];
    for (let n = 0; n < 3000; n++) {
      let raw = '';
      const length = 1 + Math.floor(random() * 30);
      for (let i = 0; i < length; i++) {
        const [from, to] = pools[Math.floor(random() * pools.length)];
        let codePoint = from + Math.floor(random() * (to - from + 1));
        if (codePoint >= 0xd800 && codePoint <= 0xdfff) codePoint = 0x41;
        raw += String.fromCodePoint(codePoint);
      }
      const cleaned = cleanDisplayName(raw);
      expect([raw, isValidDisplayName(cleaned)]).toEqual([raw, true]);
      expect([raw, cleanDisplayName(cleaned)]).toEqual([raw, cleaned]);
      expect(cleaned.length).toBeLessThanOrEqual(MAX_DISPLAY_NAME_LENGTH);
    }
  });
});

describe('the rule runs on Hermes', () => {
  // Hermes ships without Unicode property escapes: one `\p{…}` at module load crashes every
  // React Native app. The rule is code points against generated tables instead.
  it('ships no Unicode property escape', () => {
    for (const file of [
      join(__dirname, '..', 'personName.ts'),
      join(__dirname, '..', '..', 'bloom', 'Sources', 'OxyCore', 'PersonName.ts'),
      join(__dirname, '..', '..', 'bloom', 'Sources', 'OxyCore', 'PersonNameTables.ts'),
    ]) {
      expect(/\\[pP]\{/.test(readFileSync(file, 'utf8'))).toBe(false);
    }
  });
});
