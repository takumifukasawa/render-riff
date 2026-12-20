/**
 * Minimal XML property list codec for the usbmuxd protocol.
 *
 * usbmuxd (protocol version 1) exchanges small XML plists made of dict / array / string /
 * integer / real / true / false / data. A ~150 line codec covers that subset, is fully tested
 * here, and avoids pulling an XML DOM (and its churn) into the utility bundle. Not a general
 * plist library: no <date>, no binary plists, no comments inside values.
 */

export type PlistValue = string | number | boolean | Uint8Array | PlistValue[] | PlistDict;
export interface PlistDict {
  [key: string]: PlistValue;
}

const HEADER =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n';

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function writeValue(v: PlistValue): string {
  if (typeof v === 'string') return `<string>${escapeXml(v)}</string>`;
  if (typeof v === 'boolean') return v ? '<true/>' : '<false/>';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`plist: non-finite number ${String(v)}`);
    return Number.isInteger(v) ? `<integer>${String(v)}</integer>` : `<real>${String(v)}</real>`;
  }
  if (v instanceof Uint8Array) return `<data>${Buffer.from(v).toString('base64')}</data>`;
  if (Array.isArray(v)) return `<array>${v.map(writeValue).join('')}</array>`;
  const entries = Object.entries(v)
    .map(([k, x]) => `<key>${escapeXml(k)}</key>${writeValue(x)}`)
    .join('');
  return `<dict>${entries}</dict>`;
}

/** Serialise a value as an XML plist document (UTF-8 text). */
export function buildPlist(v: PlistValue): string {
  return `${HEADER}<plist version="1.0">${writeValue(v)}</plist>\n`;
}

interface Token {
  kind: 'open' | 'close' | 'empty' | 'text';
  name: string;
  text: string;
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    switch (e) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return String.fromCodePoint(
          e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10),
        );
    }
  });
}

function tokenize(xml: string): Token[] {
  const out: Token[] = [];
  const re = /<(\?[^>]*\?|![^>]*|\/?)([A-Za-z]*)[^>]*?(\/?)>/g;
  let last = 0;
  for (let m = re.exec(xml); m !== null; m = re.exec(xml)) {
    const text = xml.slice(last, m.index);
    if (text.trim() !== '') out.push({ kind: 'text', name: '', text: decodeEntities(text) });
    last = re.lastIndex;
    const lead = m[1] ?? '';
    if (lead.startsWith('?') || lead.startsWith('!')) continue; // <?xml ?>, <!DOCTYPE>
    const name = m[2] ?? '';
    if (lead === '/') out.push({ kind: 'close', name, text: '' });
    else if (m[3] === '/') out.push({ kind: 'empty', name, text: '' });
    else out.push({ kind: 'open', name, text: '' });
  }
  if (xml.slice(last).trim() !== '') throw new Error('plist: trailing text');
  return out;
}
type Parser = {
  i: number;
  readonly t: Token[];
};

function createParser(t: Token[]): Parser {
  const self: Parser = {
    i: 0,
    t,
  };
  return self;
}

function nextParser(self: Parser): Token {
  const tok = self.t[self.i++];
  if (!tok) throw new Error('plist: unexpected end');
  return tok;
}

function expectCloseParser(self: Parser, name: string): void {
  const tok = nextParser(self);
  if (tok.kind !== 'close' || tok.name !== name) throw new Error(`plist: expected </${name}>`);
}

/** Text content up to </name> (may be empty). */
function textUntilCloseParser(self: Parser, name: string): string {
  const tok = self.t[self.i];
  let text = '';
  if (tok?.kind === 'text') {
    text = tok.text;
    self.i++;
  }
  expectCloseParser(self, name);
  return text;
}

function valueParser(self: Parser): PlistValue {
  const tok = nextParser(self);
  if (tok.kind === 'empty') {
    switch (tok.name) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'string':
        return '';
      case 'dict':
        return {};
      case 'array':
        return [];
      case 'data':
        return new Uint8Array(0);
      default:
        throw new Error(`plist: unsupported <${tok.name}/>`);
    }
  }
  if (tok.kind !== 'open') throw new Error('plist: expected a value element');
  switch (tok.name) {
    case 'string':
      return textUntilCloseParser(self, 'string');
    case 'integer': {
      const s = textUntilCloseParser(self, 'integer').trim();
      if (!/^[+-]?\d+$/.test(s)) throw new Error(`plist: bad integer "${s}"`);
      return Number(s);
    }
    case 'real': {
      const n = Number(textUntilCloseParser(self, 'real').trim());
      if (!Number.isFinite(n)) throw new Error('plist: bad real');
      return n;
    }
    case 'data':
      return new Uint8Array(
        Buffer.from(textUntilCloseParser(self, 'data').replace(/\s+/g, ''), 'base64'),
      );
    case 'true':
      expectCloseParser(self, 'true');
      return true;
    case 'false':
      expectCloseParser(self, 'false');
      return false;
    case 'array': {
      const arr: PlistValue[] = [];
      while (!atCloseParser(self, 'array')) arr.push(valueParser(self));
      expectCloseParser(self, 'array');
      return arr;
    }
    case 'dict': {
      const d: PlistDict = {};
      while (!atCloseParser(self, 'dict')) {
        const k = nextParser(self);
        if (k.kind !== 'open' || k.name !== 'key') throw new Error('plist: expected <key>');
        const key = textUntilCloseParser(self, 'key');
        d[key] = valueParser(self);
      }
      expectCloseParser(self, 'dict');
      return d;
    }
    default:
      throw new Error(`plist: unsupported <${tok.name}>`);
  }
}

function atCloseParser(self: Parser, name: string): boolean {
  const tok = self.t[self.i];
  if (!tok) throw new Error('plist: unexpected end');
  return tok.kind === 'close' && tok.name === name;
}

function documentParser(self: Parser): PlistValue {
  const open = nextParser(self);
  if (open.kind !== 'open' || open.name !== 'plist') throw new Error('plist: missing <plist>');
  const v = valueParser(self);
  expectCloseParser(self, 'plist');
  if (self.i !== self.t.length) throw new Error('plist: trailing content');
  return v;
}

/** Parse an XML plist document. Throws an Error whose message starts with "plist:". */
export function parsePlist(xml: string): PlistValue {
  return documentParser(createParser(tokenize(xml)));
}
