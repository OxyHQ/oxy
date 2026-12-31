const mockEmail = {
  getMessage: jest.fn(),
  getThread: jest.fn(),
};

jest.mock('../../services/email.service', () => ({ emailService: mockEmail }));
jest.mock('../../controllers/email.controller', () => ({
  searchMessagesForUser: jest.fn(),
  sendMessageForUser: jest.fn(),
  saveDraftForUser: jest.fn(),
  suggestContactsForUser: jest.fn(),
  senderIdentityFor: jest.fn(),
}));
jest.mock('../../controllers/emailContext.controller', () => ({
  buildEmailAgentContext: jest.fn(),
}));
jest.mock('../../services/capabilityRuntimeStore.service', () => ({
  messageBelongsToMailbox: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../services/emailOutbox.service', () => ({
  listEmailOutbox: jest.fn(),
  cancelEmailOutbox: jest.fn(),
}));

import { createHash } from 'node:crypto';

import type { MessageDto } from '../../services/email.service';
import { INBOX_CAPABILITY_CATALOG } from '../inbox.catalog';
import { INBOX_TOOLS } from '../inbox.tools';

const ACCOUNT = { accountId: 'account-1' };

/** `bytes` pseudo-random bytes, base64: incompressible, as a real PNG is. */
function base64Image(bytes: number, seed: string): { base64: string; bytes: number } {
  const chunks: Buffer[] = [];
  let length = 0;
  for (let round = 0; length < bytes; round += 1) {
    const chunk = createHash('sha256').update(`${seed}:${round}`).digest();
    chunks.push(chunk);
    length += chunk.length;
  }
  const data = Buffer.concat(chunks).subarray(0, bytes);
  return { base64: data.toString('base64'), bytes };
}

const logo = base64Image(90_000, 'logo');
const banner = base64Image(60_000, 'banner');

/** The shape of a bank notification: tables, a hidden preheader, data: logos, tracked links. */
function bankHtml(): string {
  const track = (name: string) =>
    `https://click.example-bank.test/track?u=${name}&sig=${'a1b2c3d4'.repeat(8)}`;
  return `<!DOCTYPE html>
<html><head><title>Statement ready</title>
<style>.btn { color: #fff; } ${'.pad { margin: 0 } '.repeat(200)}</style>
<script>window.track = 1;</script></head>
<body>
<div style="display:none;max-height:0;overflow:hidden">Preheader nobody sees &#847; &#847; &#847;</div>
<!-- a comment -->
<table width="600"><tr><td>
  <img src="data:image/png;base64,${logo.base64}" alt="Bank logo" width="120">
</td></tr>
<tr><td>
  <h1>Your statement is ready</h1>
  <p>Dear Nate,</p>
  <p>Your monthly statement for account <b>LV12 BLUO 0000 1234</b> is available.<br>
  Please review it before <i>15 January</i>.</p>
  <ul><li>Opening balance: 1&nbsp;200.00 EUR</li><li>Closing balance: 980.50 EUR</li></ul>
  <p><a href="${track('statement')}">Open your statement</a> or
     <a href="${track('statement')}">open it here</a>.</p>
  <p><a href="${track('settings')}"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></a></p>
  <img src="data:image/jpeg;base64,${banner.base64}" width="600">
  <p style="background:url(data:image/png;base64,${logo.base64})">Footer &amp; legal</p>
  <p><a href="mailto:support@example-bank.test">support@example-bank.test</a>
     <a href="#top">Top</a> <a href="javascript:void(0)">x</a></p>
  <img src="cid:logo@bank" alt="Cid logo">
</td></tr></table>
</body></html>`;
}

function bankEmail(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    _id: 'email-big',
    id: 'email-big',
    userId: 'account-1',
    mailboxId: 'mailbox-inbox',
    messageId: '<statement@example-bank.test>',
    from: { name: 'BluOr Bank', address: 'no-reply@example-bank.test' },
    to: [{ name: 'Nate', address: 'nate@oxy.so' }],
    cc: [],
    bcc: [],
    subject: 'Your statement is ready',
    attachments: [
      {
        fileId: 'file-1',
        name: 'logo.png',
        contentType: 'image/png',
        size: logo.bytes,
        contentId: '<logo@bank>',
        isInline: true,
      },
    ],
    flags: { seen: false },
    labels: [],
    references: [],
    text: null,
    html: bankHtml(),
    headers: { received: 'x'.repeat(5000) },
    date: new Date('2026-12-30T10:00:00Z'),
    ...overrides,
  } as unknown as MessageDto;
}

/** What an MCP client receives: the adapter sends the structured result twice. */
function mcpResult(result: Record<string, unknown>): string {
  return JSON.stringify({
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result,
  });
}

const data = (result: Record<string, unknown>) => result.data as Record<string, unknown>;

beforeEach(() => {
  jest.clearAllMocks();
  mockEmail.getMessage.mockResolvedValue(bankEmail());
});

describe('readEmail on a large html email with data: images and no text part', () => {
  it('starts from an email far past a client gateway limit', () => {
    expect(JSON.stringify(bankEmail()).length).toBeGreaterThan(230_000);
  });

  it('fits the whole MCP result in well under 20 KB by default', async () => {
    const result = await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT);
    const wire = mcpResult(result);
    expect(wire.length).toBeLessThan(16_000);
    expect(wire).not.toContain('base64,');
    expect(wire).not.toMatch(/[A-Za-z0-9+/]{200,}/);
  });

  it('derives readable text from the html, keeping paragraphs and the link text', async () => {
    const { text } = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT)) as {
      text: string;
    };
    expect(text).toContain('Your statement is ready\n\nDear Nate,\n\nYour monthly statement');
    expect(text).toContain(
      'LV12 BLUO 0000 1234 is available.\nPlease review it before 15 January.',
    );
    expect(text).toContain('- Opening balance: 1 200.00 EUR\n- Closing balance: 980.50 EUR');
    expect(text).toContain('Open your statement');
    expect(text).toContain('[image: Bank logo]');
    expect(text).not.toContain('Preheader');
    expect(text).not.toContain('window.track');
    expect(text).not.toContain('.pad');
    expect(text).not.toContain('<');
  });

  it('returns deduplicated links with their anchor text', async () => {
    const { links } = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT)) as {
      links: { href: string; text: string }[];
    };
    expect(links.map((link) => link.text)).toEqual([
      'Open your statement',
      '',
      'support@example-bank.test',
    ]);
    expect(links[0]!.href).toMatch(/^https:\/\/click\.example-bank\.test\/track\?u=statement&sig=/);
    expect(new Set(links.map((link) => link.href)).size).toBe(links.length);
    expect(links.some((link) => link.href.startsWith('mailto:support@'))).toBe(true);
    expect(links.some((link) => /^(#|javascript:)/.test(link.href))).toBe(false);
  });

  it('says where the text came from and what it left out', async () => {
    const result = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT));
    expect(result.body).toMatchObject({
      format: 'text',
      textSource: 'derived-from-html',
      truncated: false,
      nextOffset: null,
    });
    expect((result.body as { dataUrisRemoved: number }).dataUrisRemoved).toBe(4);
    expect(result).not.toHaveProperty('html');
    expect(result).not.toHaveProperty('headers');
    expect(result).toMatchObject({ id: 'email-big', subject: 'Your statement is ready' });
  });

  it('replaces data: images in the html with placeholders naming the cid or the image', async () => {
    const result = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', format: 'html' }, ACCOUNT),
    ) as { html: string; text?: string };
    expect(result).not.toHaveProperty('text');
    expect(result.html).not.toContain('base64');
    expect(result.html).not.toContain('<script');
    expect(result.html).not.toContain('<style');
    // Same type and size as the inline attachment: named by its cid.
    expect(result.html).toContain('[inline image removed: cid:logo@bank, image/png, 88 KB]');
    // No attachment, no alt: its type and size.
    expect(result.html).toContain('[inline image removed: image/jpeg, 59 KB]');
    // A real cid reference is kept as it is.
    expect(result.html).toContain('src="cid:logo@bank"');
    expect(result.html).toContain('<h1>Your statement is ready</h1>');
    expect(result.html).toContain('href="https://click.example-bank.test/track?u=statement');
  });

  it('can return both forms, each inside the budget', async () => {
    const result = await INBOX_TOOLS.readEmail!({ emailId: 'email-big', format: 'both' }, ACCOUNT);
    const { text, html } = data(result) as { text: string; html: string };
    expect(text).toContain('Dear Nate');
    expect(html).toContain('<h1>');
    expect(mcpResult(result).length).toBeLessThan(16_000);
  });

  it('keeps a stored text part instead of deriving one', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({ text: 'Plain version.\n\nSee https://a.test/x.' }),
    );
    const result = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT));
    expect(result.text).toBe('Plain version.\n\nSee https://a.test/x.');
    expect(result.body).toMatchObject({ textSource: 'stored' });
  });

  it('finds the urls of a text-only email', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({
        html: null,
        text: 'Go to https://a.test/x. Or (https://b.test/y), https://a.test/x.',
      }),
    );
    const { links } = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT)) as {
      links: { href: string }[];
    };
    expect(links.map((link) => link.href)).toEqual(['https://a.test/x', 'https://b.test/y']);
  });

  it('reports an email without a body as such', async () => {
    mockEmail.getMessage.mockResolvedValue(bankEmail({ html: null, text: null }));
    const result = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT));
    expect(result.text).toBeNull();
    expect(result.links).toEqual([]);
    expect(result.body).toMatchObject({ textSource: 'none', truncated: false });
  });
});

describe('readEmail on a body longer than the budget', () => {
  const paragraphs = Array.from(
    { length: 400 },
    (_, index) => `<p>Paragraph ${index} — ${'lorem ipsum dolor sit amet '.repeat(6)}</p>`,
  ).join('\n');

  beforeEach(() => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({ html: `<html><body>${paragraphs}</body></html>` }),
    );
  });

  it('cuts with a marker, stays in budget and says where to continue', async () => {
    const result = await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT);
    const { text, body, notice } = data(result) as {
      text: string;
      body: { truncated: boolean; nextOffset: number; textChars: number };
      notice: string;
    };
    expect(body.truncated).toBe(true);
    expect(text).toMatch(/\[… text truncated: [\d,]+ more characters\. Call again with offset=\d+/);
    expect(notice).toContain('nextOffset');
    expect(mcpResult(result).length).toBeLessThan(16_000);
    expect(text).toContain('Paragraph 0 —');
    expect(text).not.toContain('Paragraph 399');
    expect(body.nextOffset).toBeGreaterThan(1000);
    expect(body.nextOffset).toBeLessThan(body.textChars);
  });

  it('reads the whole body piece by piece with offset, losing nothing', async () => {
    const pieces: string[] = [];
    let offset: number | null = 0;
    for (let guard = 0; offset !== null && guard < 200; guard += 1) {
      const result = data(
        await INBOX_TOOLS.readEmail!({ emailId: 'email-big', offset, maxBytes: 4000 }, ACCOUNT),
      ) as { text: string; body: { truncated: boolean; nextOffset: number | null } };
      pieces.push(
        result.body.truncated ? result.text.slice(0, result.text.lastIndexOf('\n[…')) : result.text,
      );
      offset = result.body.nextOffset;
    }
    const joined = pieces.join('');
    expect(joined).toContain('Paragraph 0 —');
    expect(joined).toContain('Paragraph 399 —');
    expect(joined.replace(/\s+/g, ' ').match(/Paragraph \d+ —/g)).toHaveLength(400);
  });

  it('returns the whole body when maxBytes allows it, with no marker', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({
        html: `<html><body>${paragraphs.split('\n').slice(0, 150).join('\n')}</body></html>`,
      }),
    );
    const result = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', maxBytes: 50_000 }, ACCOUNT),
    ) as { text: string; body: { truncated: boolean } };
    expect(result.body.truncated).toBe(false);
    expect(result.text).toContain('Paragraph 149 —');
    expect(result.text).not.toContain('truncated');
  });

  it('clamps an out-of-range maxBytes instead of failing', async () => {
    const small = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', maxBytes: 5 }, ACCOUNT),
    ) as { text: string };
    expect(small.text.length).toBeGreaterThan(100);
  });

  it('refuses a format it does not know', async () => {
    await expect(
      INBOX_TOOLS.readEmail!({ emailId: 'email-big', format: 'markdown' }, ACCOUNT),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('never splits a surrogate pair', async () => {
    mockEmail.getMessage.mockResolvedValue(bankEmail({ html: null, text: '😀'.repeat(5000) }));
    const result = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT)) as {
      text: string;
    };
    expect(result.text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(result.text).not.toMatch(/(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });
});

describe('readEmail metadata', () => {
  it('caps recipient lists of a mass mailing and says so', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({
        to: Array.from({ length: 300 }, (_, index) => ({ name: '', address: `p${index}@a.test` })),
      }),
    );
    const result = await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT);
    const { to, body } = data(result) as {
      to: unknown[];
      body: { listsTruncated: Record<string, number> };
    };
    expect(to).toHaveLength(25);
    expect(body.listsTruncated).toEqual({ to: 300 });
    expect(mcpResult(result).length).toBeLessThan(18_000);
  });
});

describe('getEmailThread on large html emails', () => {
  it('shows the newest messages as text inside one budget', async () => {
    mockEmail.getThread.mockResolvedValue(
      Array.from({ length: 10 }, (_, index) =>
        bankEmail({ id: `email-${index}`, mailboxId: 'mailbox-inbox' }),
      ),
    );
    const result = await INBOX_TOOLS.getEmailThread!({ emailId: 'email-9' }, ACCOUNT);
    const messages = result.data as { id: string; text: string }[];
    expect(messages.map((message) => message.id)).toEqual([
      'email-5',
      'email-6',
      'email-7',
      'email-8',
      'email-9',
    ]);
    expect(result.omittedOlder).toBe(5);
    expect(messages[0]!.text).toContain('Dear Nate');
    expect(mcpResult(result).length).toBeLessThan(18_000);
    expect(mcpResult(result)).not.toContain('base64,');
  });
});

describe('readEmail holds the finished result to its budget', () => {
  const heavy = (overrides: Partial<MessageDto> = {}) =>
    bankEmail({
      to: Array.from({ length: 100 }, (_, index) => ({
        name: `Recipient number ${index}`,
        address: `recipient.${index}@a-long-domain-name.example.test`,
      })),
      cc: Array.from({ length: 100 }, (_, index) => ({
        name: '',
        address: `copy.${index}@a-long-domain-name.example.test`,
      })),
      attachments: Array.from({ length: 60 }, (_, index) => ({
        fileId: `file-${index}`,
        name: `a-rather-long-attachment-file-name-number-${index}.pdf`,
        contentType: 'application/pdf',
        size: 1000 + index,
        contentId: null,
        isInline: false,
      })),
      references: Array.from({ length: 30 }, (_, index) => `<ref-${index}@${'h'.repeat(80)}>`),
      labels: Array.from({ length: 50 }, (_, index) => `label-${index}`),
      html: null,
      text: `${'Some reply text that goes on. '.repeat(100)}\n`,
      ...overrides,
    });

  it('trims metadata that would crowd out the body, and says what it cut', async () => {
    mockEmail.getMessage.mockResolvedValue(heavy());
    const result = await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT);
    const email = data(result) as { text: string; body: { listsTruncated: object } };
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(7000);
    expect(mcpResult(result).length).toBeLessThan(16_000);
    expect(email.text).toContain('Some reply text');
    expect(email.body.listsTruncated).toMatchObject({ to: 100, cc: 100, attachments: 60 });
  });

  it('keeps a default thread of heavy messages in budget on the wire', async () => {
    mockEmail.getThread.mockResolvedValue(
      Array.from({ length: 9 }, (_, index) => heavy({ id: `email-${index}` })),
    );
    const result = await INBOX_TOOLS.getEmailThread!({ emailId: 'email-8' }, ACCOUNT);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(7000 + 100);
    expect(mcpResult(result).length).toBeLessThan(16_500);
    const messages = result.data as { id: string; text: string }[];
    expect(messages).toHaveLength(5);
    expect(messages.every((message) => message.text.length > 0)).toBe(true);
    expect(result.omittedOlder).toBe(4);
  });

  it('counts UTF-8 bytes, not characters', async () => {
    mockEmail.getMessage.mockResolvedValue(heavy({ text: 'é€😀 '.repeat(5000) }));
    const result = await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(7000);
  });
});

describe('readEmail with both forms', () => {
  const paragraphs = Array.from(
    { length: 300 },
    (_, index) => `<p>Paragraph ${index} ${'lorem ipsum dolor sit amet '.repeat(5)}</p>`,
  ).join('\n');

  it('pages the text with offset and the html separately, repeating neither', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({ html: `<html><body>${paragraphs}</body></html>` }),
    );
    const first = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', format: 'both' }, ACCOUNT),
    ) as { text: string; html: string; body: Record<string, number | boolean> };
    expect(first.body.truncated).toBe(true);
    expect(first.html).toContain('<p>Paragraph 0 ');
    expect(first.html).toMatch(/Call again with format "html" and offset=\d+/);
    expect(first.body.htmlNextOffset).toBeGreaterThan(0);

    const next = data(
      await INBOX_TOOLS.readEmail!(
        { emailId: 'email-big', format: 'both', offset: first.body.nextOffset },
        ACCOUNT,
      ),
    ) as { text: string };
    const firstParagraphs = first.text.match(/Paragraph \d+ /g) ?? [];
    const nextParagraphs = next.text.match(/Paragraph \d+ /g) ?? [];
    const lastSeen = Number(firstParagraphs[firstParagraphs.length - 1]!.match(/\d+/)![0]);
    expect(Number(nextParagraphs[0]!.match(/\d+/)![0])).toBeLessThanOrEqual(lastSeen + 1);
    expect(Number(nextParagraphs[0]!.match(/\d+/)![0])).toBeGreaterThanOrEqual(lastSeen);
  });

  it('pages the html alone with its own offset', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({ html: `<html><body>${paragraphs}</body></html>` }),
    );
    const first = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', format: 'html' }, ACCOUNT),
    ) as { html: string; body: { nextOffset: number } };
    const second = data(
      await INBOX_TOOLS.readEmail!(
        { emailId: 'email-big', format: 'html', offset: first.body.nextOffset },
        ACCOUNT,
      ),
    ) as { html: string };
    expect(second.html.length).toBeGreaterThan(0);
    expect(first.html.includes('Paragraph 299')).toBe(false);
    expect(second.html).not.toContain('<p>Paragraph 0 ');
  });

  it('does not call an offset past the end a cut', async () => {
    const result = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', offset: 999_999 }, ACCOUNT),
    ) as { text: string; body: { truncated: boolean; nextOffset: null } };
    expect(result.text).toBe('');
    expect(result.body).toMatchObject({ truncated: false, nextOffset: null });
  });
});

describe('readEmail on awkward html', () => {
  it('removes a base64 image wrapped at 76 columns', async () => {
    const wrapped = (logo.base64.match(/.{1,76}/g) ?? []).join('\r\n');
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({
        html: `<body><p>Hello</p><img alt="Wrapped" src="data:image/png;base64,\r\n${wrapped}\r\n"><p>Bye</p></body>`,
      }),
    );
    const result = data(
      await INBOX_TOOLS.readEmail!({ emailId: 'email-big', format: 'both' }, ACCOUNT),
    ) as { html: string; text: string; body: { dataUrisRemoved: number } };
    expect(result.html).toContain('[inline image removed: cid:logo@bank, image/png, 88 KB]');
    expect(result.html).not.toMatch(/[A-Za-z0-9+/]{60,}/);
    expect(result.text).toBe('Hello\n\n[image: Wrapped]\n\nBye');
    expect(result.body.dataUrisRemoved).toBe(1);
  });

  it('keeps visible content inside a zero-font layout wrapper, and hides a zero-font preheader', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({
        html:
          '<body><div style="font-size:0;max-height:0">Hidden preheader</div>' +
          '<table style="font-size:0"><tr><td style="font-size:16px">' +
          '<a href="https://a.test/visible">Visible link</a></td></tr></table></body>',
      }),
    );
    const result = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT)) as {
      text: string;
      links: { href: string }[];
    };
    expect(result.text).toBe('Visible link');
    expect(result.links.map((link) => link.href)).toEqual(['https://a.test/visible']);
  });

  it('says so when the html is longer than can be processed', async () => {
    mockEmail.getMessage.mockResolvedValue(
      bankEmail({ html: `<body><p>First</p>${'<p>x</p>'.repeat(600_000)}</body>` }),
    );
    const result = data(await INBOX_TOOLS.readEmail!({ emailId: 'email-big' }, ACCOUNT)) as {
      body: { sourceTruncated: { parsedChars: number; totalChars: number } };
      notice: string;
    };
    expect(result.body.sourceTruncated.totalChars).toBeGreaterThan(
      result.body.sourceTruncated.parsedChars,
    );
    expect(result.notice).toContain('longer than can be processed');
  });
});

describe('the catalog advertises the reading options', () => {
  const tool = (name: string) =>
    INBOX_CAPABILITY_CATALOG.tools.find((entry) => entry.name === name)!;

  it('documents format, maxBytes and offset on readEmail, and keeps emailId required', () => {
    const schema = tool('readEmail').inputSchema as {
      properties: Record<string, { enum?: string[]; default?: unknown }>;
      required: string[];
    };
    expect(schema.required).toEqual(['emailId']);
    expect(schema.properties.format).toMatchObject({
      enum: ['text', 'html', 'both'],
      default: 'text',
    });
    expect(schema.properties.maxBytes).toMatchObject({ default: 7000 });
    expect(schema.properties).toHaveProperty('offset');
    expect(tool('readEmail').description).toMatch(/links/);
    expect(tool('readEmail').description).toMatch(/base64/);
  });
});
