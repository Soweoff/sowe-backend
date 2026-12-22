// A API do Zoho exige este formato para incluir a descrição na listagem.
export const ZOHO_DETAILS = { Accept: 'application/json+large' };
export const LEGACY_PLACEHOLDER = 'Sem descrição adicional';

export interface ZohoEvent {
  uid: string;
  title: string;
  etag?: string | number;
  description?: string;
  richtext_description?: string;
  dateandtime?: { start?: string; end?: string };
  start?: string;
  end?: string;
  rrule?: string;
  reminders?: { action: string; minutes: string | number }[];
  calendar_alarm?: boolean;
  attendees?: { email: string; role?: string }[];
  isprivate?: boolean;
}

// Uma janela vazia pode chegar como uma mensagem dentro de "events".
// Não basta a ausência de UID: um compromisso privado também pode não ter UID.
export function isEmptyListMarker(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row);
  if (!keys.length) return true;
  const message = row.message ?? row.msg;
  return (
    keys.every((key) => ['message', 'msg', 'code', 'status'].includes(key)) &&
    typeof message === 'string' &&
    /^no events?(?: found| available| to display)?[.!]?$/i.test(
      message.trim(),
    ) &&
    (row.status == null ||
      row.status === 200 ||
      row.status === '200' ||
      (typeof row.status === 'string' &&
        row.status.toLowerCase() === 'success')) &&
    (row.code == null || [0, 200, '0', '200'].some((code) => row.code === code))
  );
}

// Diagnóstico com vocabulário fixo. Nunca registrar valores ou nomes livres
// vindos da agenda (podem conter contatos ou identificadores).
export function eventShape(value: unknown): string {
  if (!value || typeof value !== 'object')
    return value === null ? 'null' : typeof value;
  if (Array.isArray(value)) return 'array';
  const fields = (
    'message msg status code error data events event caluid calid timezone hasmore more count ' +
    'uid id title start end dateandtime rrule isallday isprivate description duration etag range calendar calendaruid'
  ).split(' ');
  const keys = Object.keys(value).map((key) => key.toLowerCase());
  const known = fields.filter((field) => keys.includes(field));
  return `${known.join(',')};other=${keys.length - known.length}`;
}

export function eventDescription(status: string, description: string) {
  const value = `[STATUS:${status}] \n\n${description}`;
  if (value.length > 10000)
    throw new RangeError(
      'A descrição e o status excedem o limite de 10.000 caracteres do Zoho.',
    );
  return value;
}

// O texto simples é a fonte preferencial. Nunca renderizar HTML do calendário.
function richTextPreview(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(div|p|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, '&')
    .trimEnd();
}

export function readDescription(
  event: Pick<ZohoEvent, 'description' | 'richtext_description'>,
) {
  const raw =
    event.description ||
    (event.richtext_description
      ? richTextPreview(event.richtext_description)
      : '');
  // Só a marca inicial é nossa. Não remover colchetes ou espaços do texto do cliente.
  const text = raw.replace(/\r\n?/g, '\n');
  const prefix = /^\[STATUS:([^\]\n]+)\][ \t]*\n?\n?/.exec(text);
  const status = prefix?.[1].trim() || 'Agendado';
  const description = prefix ? text.slice(prefix[0].length) : text;
  return { status, description };
}

const DAY = 86_400_000;
function utcDay(value: string): number {
  const stamp = Date.parse(value + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(stamp) ||
    new Date(stamp).toISOString().slice(0, 10) !== value
  ) {
    throw new RangeError('Data inválida para consulta do calendário.');
  }
  return stamp;
}

export function nextCalendarDay(day: string) {
  return new Date(utcDay(day) + DAY).toISOString().slice(0, 10);
}

// FullCalendar usa fim exclusivo e pode mostrar 6 semanas. O Zoho aceita
// no máximo 31 dias por consulta. Meia-noite de Brasília = 03:00 UTC.
export function eventRanges(from?: string, to?: string) {
  if (from === undefined && to === undefined) {
    const now = new Date(Date.now() - 3 * 3600000);
    now.setUTCDate(1);
    from = now.toISOString().slice(0, 10);
    now.setUTCMonth(now.getUTCMonth() + 1);
    to = now.toISOString().slice(0, 10);
  }
  const start = utcDay(from ?? '') + 3 * 3600000;
  const end = utcDay(to ?? '') + 3 * 3600000;
  if (end <= start || end - start > 62 * DAY) {
    throw new RangeError('Consulte de 1 a 62 dias por vez.');
  }
  const stamp = (ms: number) =>
    new Date(ms).toISOString().replace(/[-:]/g, '').replace('.000', '');
  const ranges: { start: string; end: string }[] = [];
  for (let at = start; at < end; at += 31 * DAY) {
    ranges.push({
      start: stamp(at),
      end: stamp(Math.min(at + 31 * DAY, end) - 1000),
    });
  }
  return ranges;
}

export function zohoLocalDate(value?: string): string | null {
  if (!value) return null;
  const match =
    /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z|[+-]\d\d:?\d\d)?)?$/.exec(
      value,
    );
  if (!match) return null;
  const [, y, m, d, h, min, sec, zone] = match;
  const date = `${y}-${m}-${d}`;
  if (!h) return date;
  const local = `${date}T${h}:${min}:${sec}`;
  if (!zone) return local;
  const instant = Date.parse(local + zone);
  if (!Number.isFinite(instant)) return null;
  return new Date(instant - 3 * 3600000).toISOString().slice(0, 19);
}
