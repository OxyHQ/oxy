import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterMap } from 'parse5';

import type { AttachmentDto, MessageDto } from '../services/email.service';
import {
  INBOX_EMAIL_DEFAULT_FORMAT,
  INBOX_EMAIL_DEFAULT_MAX_BYTES,
  INBOX_EMAIL_MAX_MAX_BYTES,
  INBOX_EMAIL_MIN_MAX_BYTES,
  type InboxEmailFormat,
} from './inbox.catalog';

/**
 * How an email is shown to a MODEL: the view `readEmail` and `getEmailThread`
 * return, for every transport.
 *
 * A stored email is written for a mail client. Marketing and bank mail carries
 * its logos as base64 `data:` URIs inside the html (often also as CID
 * attachments) and may have no text part at all, so the raw record can be
 * hundreds of kilobytes of which the model could read none: a client gateway
 * cuts a tool result at about 20 KB, and what survived was the head of an html
 * document made of base64. This module is the root fix — nothing here changes a
 * stored email, only what the tool says about it:
 *
 *  - an inline `data:` image or URI never reaches the output; an html image is
 *    replaced by a short placeholder naming it (`cid:` when an inline
 *    attachment matches, else its alt text, else its type and size);
 *  - an email with no plain-text part gets one derived from its html
 *    (paragraphs and line breaks kept, hidden preheader text left out);
 *  - the links of the message come back as a deduplicated `{ href, text }`
 *    list, so no URL has to be dug out of the body;
 *  - the whole result is bounded by `maxBytes`, and every cut says so, with the
 *    `offset` that continues it.
 *
 * The byte budget is for the serialized `data`. The MCP adapter sends a
 * structured result twice (as `structuredContent` and as its text content), so
 * the default leaves a client's whole result far below a 20 KB cut.
 */

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];

export interface EmailLink {
  href: string;
  /** The anchor's visible text; empty when the link has none. */
  text: string;
}

export interface EmailViewOptions {
  readonly format: InboxEmailFormat;
  /** Byte budget for the whole returned email, metadata included. */
  readonly maxBytes: number;
  /** Characters of the body to skip, to read past an earlier cut. */
  readonly offset: number;
}

// ─── Limits ─────────────────────────────────────────────────────────

/** Html is parsed up to this many characters, after its data URIs are gone. */
const MAX_PARSE_CHARS = 1_500_000;
/** The body never gets less than this, whatever the metadata weighs. */
const MIN_BODY_BYTES = 600;
/** Reserved for the cut notice and the keys around the body. */
const ENVELOPE_BYTES = 450;
/** Links get at most this share of the body budget, so they never crowd out the text. */
const LINK_SHARE = 0.3;
const MAX_LINK_TEXT = 160;
const MAX_LINKS = 60;
const MAX_RECIPIENTS = 25;
const MAX_ATTACHMENTS = 40;
const MAX_REFERENCES = 10;
const MAX_LABELS = 30;
const MAX_SMALL_FIELD_BYTES = 1500;
const MAX_NAME = 200;
const MAX_SUBJECT = 1000;

// ─── Small helpers ──────────────────────────────────────────────────

const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).length;
}

/** The bytes a string costs once JSON-encoded as a value (quotes included). */
function jsonBytes(value: unknown): number {
  return byteLength(JSON.stringify(value) ?? 'null');
}

/**
 * The longest slice of `value` from `start` whose JSON-encoded form fits
 * `budget` bytes. Never ends inside a surrogate pair.
 */
function fitSlice(value: string, start: number, budget: number): { piece: string; end: number } {
  let end = Math.min(value.length, start + Math.max(0, budget));
  for (let guard = 0; guard < 24; guard += 1) {
    const piece = value.slice(start, end);
    const size = jsonBytes(piece) - 2;
    if (size <= budget || piece.length === 0) break;
    end = start + Math.max(0, Math.floor(piece.length * (budget / size) * 0.97) - 1);
  }
  if (end > start && end < value.length) {
    const last = value.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  // Prefer to stop at a line, then a word, when that costs little.
  if (end < value.length) {
    const window = value.slice(start, end);
    const cutAt = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    if (cutAt > window.length * 0.85) end = start + cutAt;
  }
  return { piece: value.slice(start, end), end };
}

function cap(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

// ─── Inline data ────────────────────────────────────────────────────

/** A `data:` URI with a payload: `data:image/png;base64,AAAA…`. */
const DATA_URI = /data:([\w.+-]+\/[\w.+-]+)((?:;[\w.+=-]+)*),([^"'()\s<>]*)/gi;
/** What {@link DATA_URI} leaves in html: short, inert and still carries what it was. */
const REMOVED_URI = /^data-removed:([\w.+-]+\/[\w.+-]+);bytes=(\d+)$/;
/** A long unbroken run of base64 that is not inside a data URI (a stray blob). */
const BASE64_BLOB = /[A-Za-z0-9+/]{400,}={0,2}/g;

function decodedBytes(parameters: string, payload: string): number {
  if (!/;base64/i.test(parameters)) return payload.length;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/** Every data URI becomes `data-removed:<type>;bytes=<n>`. */
function removeDataUris(value: string): string {
  return value.replace(
    DATA_URI,
    (_match, type: string, parameters: string, payload: string) =>
      `data-removed:${type.toLowerCase()};bytes=${decodedBytes(parameters, payload)}`,
  );
}

/** The last guard over anything about to be returned. */
function withoutInlineBlobs(value: string): string {
  return removeDataUris(value).replace(BASE64_BLOB, '[base64 data removed]');
}

function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Names an inline image removed from the html. An inline attachment of the same
 * type and decoded size is the same image by another route (the CID copy), so it
 * is named by its `cid:`; otherwise by its alt text; otherwise by type and size.
 */
function imagePlaceholder(
  element: Element,
  attachments: readonly AttachmentDto[],
  type: string,
  bytes: number,
): string {
  const alt = attribute(element, 'alt')?.trim() || attribute(element, 'title')?.trim();
  const match = attachments.find(
    (attachment) =>
      attachment.isInline &&
      attachment.size === bytes &&
      attachment.contentType.toLowerCase() === type,
  );
  const name = match?.contentId
    ? `cid:${match.contentId.replace(/^<|>$/g, '')}`
    : match?.name || (alt ? cap(alt.replace(/\s+/g, ' '), 80) : undefined);
  return `[inline image removed: ${name ? `${name}, ` : ''}${type}, ${humanBytes(bytes)}]`;
}

// ─── Html tree ──────────────────────────────────────────────────────

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

function childrenOf(node: Node): readonly Node[] {
  if ('content' in node && node.nodeName === 'template') return [];
  return 'childNodes' in node ? node.childNodes : [];
}

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

function textValue(node: Node): string | undefined {
  return node.nodeName === '#text' && 'value' in node ? node.value : undefined;
}

function parseHtml(html: string): ParentNode {
  // Data URIs go first: a base64 image is most of a large email, and nothing
  // downstream wants to parse it.
  const slim = removeDataUris(html);
  return parse(slim.length > MAX_PARSE_CHARS ? slim.slice(0, MAX_PARSE_CHARS) : slim);
}

function findBody(document: ParentNode): ParentNode {
  const stack: Node[] = [...childrenOf(document)];
  while (stack.length > 0) {
    const node = stack.shift() as Node;
    if (isElement(node) && node.tagName === 'body') return node;
    if (isElement(node) && node.tagName === 'html') stack.unshift(...childrenOf(node));
  }
  return document;
}

/** Elements whose content is never part of what a reader sees. */
const INVISIBLE = new Set([
  'head',
  'script',
  'style',
  'template',
  'noscript',
  'svg',
  'title',
  'iframe',
  'object',
  'embed',
  'canvas',
  'audio',
  'video',
]);
const PARAGRAPH = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'ul',
  'ol',
]);
const BLOCK = new Set([
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'nav',
  'aside',
  'form',
  'address',
  'figure',
  'figcaption',
  'center',
  'dl',
  'dt',
  'dd',
  'li',
  'tr',
  'table',
  'tbody',
  'thead',
  'tfoot',
  'fieldset',
  'details',
  'summary',
]);

/** Preheaders and tracking spacers hide themselves; a reader never sees them. */
function isHidden(element: Element): boolean {
  if (attribute(element, 'hidden') !== undefined) return true;
  if (attribute(element, 'aria-hidden') === 'true' && element.tagName !== 'a') return true;
  const style = attribute(element, 'style');
  return (
    style !== undefined &&
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|max-height\s*:\s*0(?:px)?\s*(?:;|$)|font-size\s*:\s*0(?:px)?\s*(?:;|$))/i.test(
      style,
    )
  );
}

const ZERO_WIDTH = /\u034f|[\u00ad\u200b-\u200f\u2060\ufeff]/g;

function collapse(value: string): string {
  return value.replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim();
}

/** The visible text of a subtree on one line, for an anchor's label. */
function inlineText(node: Node): string {
  const direct = textValue(node);
  if (direct !== undefined) return direct;
  if (isElement(node)) {
    if (INVISIBLE.has(node.tagName) || isHidden(node)) return '';
    if (node.tagName === 'img') return attribute(node, 'alt') ?? '';
  }
  return childrenOf(node).map(inlineText).join(' ');
}

/** Plain text with the layout a reader sees: blank line between paragraphs, one per line break. */
class TextWriter {
  private out = '';
  private breaks = 0;
  private space = false;

  get empty(): boolean {
    return this.out.length === 0;
  }

  lineBreak(count: number): void {
    if (this.out) this.breaks = Math.max(this.breaks, count);
    this.space = false;
  }

  gap(): void {
    if (this.out && !this.out.endsWith('\n') && this.breaks === 0) this.space = true;
  }

  write(value: string): void {
    if (!value) return;
    if (this.breaks > 0) this.out += '\n'.repeat(this.breaks);
    else if (this.space && this.out && !/\s$/.test(this.out)) this.out += ' ';
    this.breaks = 0;
    this.space = false;
    this.out += value;
  }

  /** Whitespace in the source: a separator, never a character. */
  separate(): void {
    this.gap();
  }

  toString(): string {
    return this.out
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}

function renderText(node: Node, writer: TextWriter, pre: boolean, listIndex: number[]): void {
  const value = textValue(node);
  if (value !== undefined) {
    if (pre) {
      writer.write(value.replace(ZERO_WIDTH, ''));
      return;
    }
    const clean = value.replace(ZERO_WIDTH, '');
    const core = clean.replace(/\s+/g, ' ').trim();
    if (core === '') {
      writer.separate();
      return;
    }
    if (/^\s/.test(clean)) writer.separate();
    writer.write(core);
    if (/\s$/.test(clean)) writer.separate();
    return;
  }
  if (!isElement(node)) {
    for (const child of childrenOf(node)) renderText(child, writer, pre, listIndex);
    return;
  }

  const tag = node.tagName;
  if (INVISIBLE.has(tag) || isHidden(node)) return;
  if (tag === 'br') {
    writer.lineBreak(1);
    return;
  }
  if (tag === 'hr') {
    writer.lineBreak(2);
    writer.write('---');
    writer.lineBreak(2);
    return;
  }
  if (tag === 'img') {
    const alt = collapse(attribute(node, 'alt') ?? '');
    if (alt) writer.write(`[image: ${cap(alt, 120)}]`);
    return;
  }

  const paragraph = PARAGRAPH.has(tag);
  const block = paragraph || BLOCK.has(tag);
  if (block) writer.lineBreak(paragraph ? 2 : 1);
  if (tag === 'td' || tag === 'th') writer.gap();
  if (tag === 'li') {
    const index = listIndex[listIndex.length - 1] ?? 0;
    writer.lineBreak(1);
    writer.write(index > 0 ? `${index}. ` : '- ');
    if (index > 0) listIndex[listIndex.length - 1] = index + 1;
  }
  if (tag === 'ol') listIndex.push(1);
  else if (tag === 'ul') listIndex.push(0);

  const preformatted = pre || tag === 'pre';
  for (const child of childrenOf(node)) renderText(child, writer, preformatted, listIndex);

  if (tag === 'ol' || tag === 'ul') listIndex.pop();
  if (block) writer.lineBreak(paragraph ? 2 : 1);
}

export function htmlToText(document: ParentNode): string {
  const writer = new TextWriter();
  renderText(findBody(document), writer, false, []);
  return writer.toString();
}

// ─── Links ──────────────────────────────────────────────────────────

const SKIPPED_LINK = /^(?:#|javascript:|data:|data-removed:|about:|cid:)/i;

function addLink(links: Map<string, EmailLink>, rawHref: string, rawText: string): void {
  const href = rawHref.replace(/\s+/g, '').trim();
  if (href === '' || SKIPPED_LINK.test(href)) return;
  const text = cap(collapse(rawText), MAX_LINK_TEXT);
  const known = links.get(href);
  if (!known) links.set(href, { href, text });
  else if (known.text === '' && text !== '') known.text = text;
}

function collectLinks(node: Node, links: Map<string, EmailLink>): void {
  if (isElement(node)) {
    if (INVISIBLE.has(node.tagName) || isHidden(node)) return;
    if (node.tagName === 'a') {
      const href = attribute(node, 'href');
      if (href !== undefined) {
        addLink(
          links,
          href,
          inlineText(node) || attribute(node, 'title') || attribute(node, 'aria-label') || '',
        );
      }
    }
  }
  for (const child of childrenOf(node)) collectLinks(child, links);
}

const BARE_URL = /https?:\/\/[^\s<>"'`)\]]+/gi;

/** Links of an email that has no html: the URLs its text mentions. */
function urlsIn(text: string): Map<string, EmailLink> {
  const links = new Map<string, EmailLink>();
  for (const match of text.matchAll(BARE_URL)) {
    addLink(links, match[0].replace(/[.,;:!?]+$/, ''), '');
  }
  return links;
}

// ─── Html output ────────────────────────────────────────────────────

/**
 * The html with its inline images replaced by placeholders, and without what
 * only a mail client uses: scripts, styles, comments and the head.
 */
function renderHtml(document: ParentNode, attachments: readonly AttachmentDto[]): string {
  const clean = (parent: ParentNode): void => {
    const adapter = parent.childNodes;
    for (let index = adapter.length - 1; index >= 0; index -= 1) {
      const node = adapter[index] as Node;
      if (node.nodeName === '#comment') {
        adapter.splice(index, 1);
        continue;
      }
      if (!isElement(node)) continue;
      if (INVISIBLE.has(node.tagName)) {
        adapter.splice(index, 1);
        continue;
      }
      if (node.tagName === 'img') {
        const removed = REMOVED_URI.exec(attribute(node, 'src')?.trim() ?? '');
        if (removed) {
          const placeholder = imagePlaceholder(
            node,
            attachments,
            removed[1] as string,
            Number(removed[2]),
          );
          const replacement = defaultTreeAdapter.createTextNode(placeholder);
          replacement.parentNode = parent;
          adapter.splice(index, 1, replacement);
          continue;
        }
      }
      clean(node);
    }
  };
  const body = findBody(document);
  clean(body);
  return withoutInlineBlobs(serialize(body)).trim();
}

// ─── Metadata ───────────────────────────────────────────────────────

type Meta = Record<string, unknown>;

function limited<T>(list: readonly T[] | undefined, limit: number): T[] | undefined {
  return list === undefined ? undefined : list.slice(0, limit);
}

/**
 * The email without its bodies and raw headers, every unbounded list capped.
 * `slim` is the thread form: just what identifies and orders a message.
 */
function compactMeta(
  email: MessageDto,
  slim: boolean,
): { meta: Meta; capped: Record<string, number> } {
  const { text: _text, html: _html, headers: _headers, ...rest } = email;
  const capped: Record<string, number> = {};
  const list = <T>(
    name: string,
    value: readonly T[] | undefined,
    limit: number,
  ): T[] | undefined => {
    if (value && value.length > limit) capped[name] = value.length;
    return limited(value, limit);
  };

  const recipientLimit = slim ? 8 : MAX_RECIPIENTS;
  const meta: Meta = {
    ...rest,
    to: list('to', email.to, recipientLimit),
    cc: list('cc', email.cc, recipientLimit),
    bcc: list('bcc', email.bcc, recipientLimit),
    subject: cap(email.subject ?? '', MAX_SUBJECT),
    attachments: list('attachments', email.attachments, MAX_ATTACHMENTS)?.map((attachment) => ({
      ...attachment,
      name: cap(attachment.name, MAX_NAME),
    })),
    references: list('references', email.references, MAX_REFERENCES)?.map((id) => cap(id, 300)),
    labels: list('labels', email.labels, MAX_LABELS),
    threadParticipants: list('threadParticipants', email.threadParticipants, 20),
  };
  if (slim) {
    for (const key of ['card', 'highlights', 'senderAvatarPath', 'threadParticipants']) {
      delete meta[key];
    }
  } else {
    for (const key of ['card', 'highlights'] as const) {
      if (meta[key] !== undefined && jsonBytes(meta[key]) > MAX_SMALL_FIELD_BYTES) delete meta[key];
    }
  }
  for (const key of Object.keys(meta)) {
    if (meta[key] === undefined) delete meta[key];
  }
  return { meta, capped };
}

// ─── The view ───────────────────────────────────────────────────────

function notice(label: string, remainingChars: number, next: number): string {
  return `[… ${label} truncated: ${remainingChars.toLocaleString('en-US')} more characters. Call again with offset=${next} to continue, or a larger maxBytes.]`;
}

/**
 * One email as a model reads it. See the module comment for the guarantees; the
 * result's size is `options.maxBytes` plus the cut notices, whatever the stored
 * email weighs.
 */
export function readableEmail(
  email: MessageDto,
  options: EmailViewOptions,
  shape: { slim?: boolean } = {},
): Record<string, unknown> {
  const { meta, capped } = compactMeta(email, shape.slim === true);
  const attachments = email.attachments ?? [];

  const storedText = typeof email.text === 'string' ? email.text : '';
  const storedHtml = typeof email.html === 'string' ? email.html : '';
  const document = storedHtml.trim() !== '' ? parseHtml(storedHtml) : undefined;

  const hasStoredText = storedText.trim() !== '';
  const fullText = withoutInlineBlobs(
    hasStoredText ? storedText.trim() : document ? htmlToText(document) : '',
  );
  const textSource = hasStoredText ? 'stored' : fullText !== '' ? 'derived-from-html' : 'none';

  const allLinks = document
    ? (() => {
        const found = new Map<string, EmailLink>();
        collectLinks(document, found);
        return found;
      })()
    : urlsIn(fullText);

  const wantsText = options.format !== 'html';
  const wantsHtml = options.format !== 'text';
  const rendered = wantsHtml && document ? renderHtml(document, attachments) : undefined;
  const fullHtml = rendered ?? '';
  const dataUrisRemoved =
    (storedHtml.match(DATA_URI)?.length ?? 0) + (storedText.match(DATA_URI)?.length ?? 0);

  const budget = Math.min(
    Math.max(options.maxBytes, INBOX_EMAIL_MIN_MAX_BYTES),
    INBOX_EMAIL_MAX_MAX_BYTES,
  );
  const available = Math.max(MIN_BODY_BYTES, budget - jsonBytes(meta) - ENVELOPE_BYTES);

  // Links first, up to their share: a few hundred bytes of URLs are worth more
  // than the same bytes of body, and they are the part a cut text loses.
  const linkBudget = Math.floor(available * LINK_SHARE);
  const links: EmailLink[] = [];
  let linkBytes = 0;
  for (const link of allLinks.values()) {
    if (links.length >= MAX_LINKS) break;
    const cost = jsonBytes(link) + 1;
    if (linkBytes + cost > linkBudget) continue;
    links.push(link);
    linkBytes += cost;
  }

  const bodyBudget = Math.max(MIN_BODY_BYTES / 2, available - linkBytes);
  const start = Math.max(0, Math.floor(options.offset));
  const parts: { name: 'text' | 'html'; full: string }[] = [];
  if (wantsText) parts.push({ name: 'text', full: fullText });
  if (wantsHtml) parts.push({ name: 'html', full: fullHtml });

  const data: Meta = { ...meta };
  const body: Record<string, unknown> = {
    format: options.format,
    textSource,
    truncated: false,
  };
  let remaining = bodyBudget;
  let nextOffset: number | null = null;
  const noticeBudget = 160;

  parts.forEach((part, index) => {
    const share = index === parts.length - 1 ? remaining : Math.floor(remaining / 2);
    const total = part.full.length;
    body[`${part.name}Chars`] = total;
    if (start >= total) {
      data[part.name] = total === 0 ? null : '';
      if (total > 0) body.truncated = true;
      remaining -= 8;
      return;
    }
    const whole = fitSlice(part.full, start, share);
    const fits = whole.end >= total;
    let piece = whole.piece;
    let end = whole.end;
    if (!fits) {
      const slice = fitSlice(part.full, start, Math.max(0, share - noticeBudget));
      piece = slice.piece;
      end = slice.end;
      body.truncated = true;
      nextOffset = nextOffset === null ? end : Math.min(nextOffset, end);
      piece += `\n${notice(part.name, total - end, end)}`;
    }
    data[part.name] = piece;
    remaining -= jsonBytes(piece);
  });

  body.offset = start;
  body.nextOffset = nextOffset;
  body.dataUrisRemoved = dataUrisRemoved;
  if (Object.keys(capped).length > 0) body.listsTruncated = capped;
  data.links = links;
  body.links = { total: allLinks.size, returned: links.length };
  data.body = body;
  if (body.truncated === true) {
    data.notice =
      'The body was cut to fit maxBytes. Use body.nextOffset as `offset` to read on, or raise maxBytes ' +
      `(up to ${INBOX_EMAIL_MAX_MAX_BYTES}).`;
  }
  return data;
}

// ─── Options ────────────────────────────────────────────────────────

/**
 * The reading options from tool input, defaulting to the compact form an agent
 * wants. Invalid values were refused by the schema; this keeps a direct caller
 * honest and gives TypeScript its types.
 */
export function emailViewOptions(
  input: Readonly<Record<string, unknown>>,
  defaults: { maxBytes?: number } = {},
): EmailViewOptions {
  const format = input.format ?? INBOX_EMAIL_DEFAULT_FORMAT;
  if (format !== 'text' && format !== 'html' && format !== 'both') {
    throw new RangeError('format must be text, html or both');
  }
  const maxBytes = input.maxBytes ?? defaults.maxBytes ?? INBOX_EMAIL_DEFAULT_MAX_BYTES;
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes)) {
    throw new RangeError('maxBytes must be a number');
  }
  const offset = input.offset ?? 0;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) {
    throw new RangeError('offset must be a non-negative number');
  }
  return {
    format,
    maxBytes: Math.min(
      Math.max(Math.floor(maxBytes), INBOX_EMAIL_MIN_MAX_BYTES),
      INBOX_EMAIL_MAX_MAX_BYTES,
    ),
    offset: Math.floor(offset),
  };
}
