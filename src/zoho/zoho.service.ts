import { Injectable, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';
import {
  AccessTokenCache,
  encodeEventId,
  type FetchedToken,
  isTransientError,
  parseExpiresInSec,
  toZohoFormat,
  withRetry,
} from './zoho.utils';

import {
  type ZohoEvent,
  isEmptyListMarker,
  eventShape,
  eventDescription,
  readDescription,
  ZOHO_DETAILS,
  LEGACY_PLACEHOLDER,
  eventRanges,
  nextCalendarDay,
  zohoLocalDate,
} from './zoho.events';

import type { ZohoEventDto, UpdateZohoEventDto } from './dto/zoho-event.dto';

type CalendarKey = 'personal' | 'tnk_store';

interface TokenResponse {
  error?: string;
  access_token?: string;
  expires_in_sec?: number | string;
  expires_in?: number | string;
}

interface ZohoError {
  response?: { status?: number };
  code?: string;
}

const REQUEST_TIMEOUT_MS = 15_000;
const RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;

@Injectable()
export class ZohoService {
  // O access token do Zoho vale ~1h. Guardamos em memória em vez de pedir um
  // novo a cada requisição (o Zoho limita quantos tokens cada refresh token
  // pode gerar em poucos minutos, o que causava falhas intermitentes).
  private readonly tokenCache = new AccessTokenCache();

  constructor(private configService: ConfigService) {}

  // Contas de outras regiões usam outros domínios (zoho.eu, zoho.in...).
  private get accountsUrl(): string {
    return (
      this.configService.get<string>('ZOHO_ACCOUNTS_URL') ||
      'https://accounts.zoho.com'
    );
  }

  private get calendarApiUrl(): string {
    return (
      this.configService.get<string>('ZOHO_CALENDAR_API_URL') ||
      'https://calendar.zoho.com/api/v1'
    );
  }

  private async requestNewToken(): Promise<FetchedToken> {
    const clientId = this.configService.get<string>('ZOHO_CLIENT_ID');
    const clientSecret = this.configService.get<string>('ZOHO_CLIENT_SECRET');
    const refreshToken = this.configService.get<string>('ZOHO_REFRESH_TOKEN');

    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpException(
        'Credenciais Zoho não configuradas',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // Credenciais no corpo da requisição (e não na URL), para não aparecerem
    // em logs de acesso.
    const body = new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    });

    try {
      const response = await withRetry(
        () =>
          axios.post<TokenResponse>(
            `${this.accountsUrl}/oauth/v2/token`,
            body,
            {
              timeout: REQUEST_TIMEOUT_MS,
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            },
          ),
        {
          retries: RETRIES,
          baseDelayMs: RETRY_BASE_DELAY_MS,
          shouldRetry: isTransientError,
        },
      );

      if (response.data?.error || !response.data?.access_token) {
        throw new Error(response.data?.error || 'Resposta sem access_token');
      }

      return {
        token: response.data.access_token,
        expiresInSec: parseExpiresInSec(response.data),
      };
    } catch (error) {
      const cause = error as ZohoError;
      console.error('ZOHO AUTH ERROR:', cause?.response?.status ?? cause?.code);

      // Não usamos 401 aqui de propósito: o frontend trata 401 como
      // "sessão expirada" e deslogaria o usuário por um problema do Zoho.
      throw new HttpException(
        'Falha na autenticação com o Zoho',
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  async getAccessToken(): Promise<string> {
    return this.tokenCache.get(() => this.requestNewToken());
  }

  private async send<T = unknown>(
    config: AxiosRequestConfig,
    forceNewToken: boolean,
  ): Promise<AxiosResponse<T>> {
    if (forceNewToken) this.tokenCache.invalidate();

    const token = await this.getAccessToken();

    const response = await axios.request<T>({
      timeout: REQUEST_TIMEOUT_MS,
      ...config,
      headers: {
        ...config.headers,
        Authorization: `Zoho-oauthtoken ${token}`,
      },
    });

    // Algumas respostas do provedor sinalizam erro dentro de um HTTP 200.
    const body = response.data as {
      error?: unknown;
      errors?: unknown[];
    } | null;
    if (body?.error || body?.errors?.length) {
      throw new HttpException(
        'O Zoho não confirmou a operação.',
        HttpStatus.BAD_GATEWAY,
      );
    }
    return response;
  }

  /**
   * Faz a chamada à API do Zoho com:
   * - token em cache;
   * - se o Zoho responder 401 (token revogado/expirado), gera um token novo
   *   e repete a chamada uma vez;
   * - novas tentativas em falhas transitórias (rede, 429, 5xx), apenas para
   *   operações idempotentes. Criar evento NÃO é repetido, para não duplicar.
   */
  private async zohoRequest<T = unknown>(
    config: AxiosRequestConfig,
    idempotent: boolean,
  ): Promise<AxiosResponse<T>> {
    const run = async () => {
      try {
        return await this.send<T>(config, false);
      } catch (error) {
        if ((error as ZohoError)?.response?.status === 401) {
          return this.send<T>(config, true);
        }

        throw error;
      }
    };

    if (!idempotent) return run();

    return withRetry(run, {
      retries: RETRIES,
      baseDelayMs: RETRY_BASE_DELAY_MS,
      shouldRetry: isTransientError,
    });
  }

  // Traduz o erro do Zoho para uma resposta clara. O motivo real fica nos
  // logs do servidor (procure por "ZOHO ERROR").
  private toHttpException(
    error: unknown,
    fallbackMessage: string,
  ): HttpException {
    if (error instanceof HttpException) return error;

    if (error instanceof RangeError) {
      return new HttpException(error.message, HttpStatus.BAD_REQUEST);
    }

    const cause = error as ZohoError;
    const status = cause?.response?.status;

    console.error(
      `ZOHO ERROR [${fallbackMessage}] status=${status ?? cause?.code ?? 'n/a'}`,
    );

    if (status === 409 || status === 412) {
      return this.staleEvent();
    }

    if (status === 429) {
      return new HttpException(
        'O Zoho limitou as requisições. Tente novamente em instantes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (status === 404) {
      return new HttpException(
        'Evento ou calendário não encontrado no Zoho',
        HttpStatus.NOT_FOUND,
      );
    }

    if (status === 400) {
      return new HttpException(
        'O Zoho rejeitou os dados do evento',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (cause?.code === 'ECONNABORTED' || cause?.code === 'ETIMEDOUT') {
      return new HttpException(
        'O Zoho demorou demais para responder. Tente novamente.',
        HttpStatus.GATEWAY_TIMEOUT,
      );
    }

    return new HttpException(fallbackMessage, HttpStatus.BAD_GATEWAY);
  }

  private getCalendarId(calendar: CalendarKey = 'tnk_store'): string {
    let calendarId: string | undefined;

    if (calendar === 'personal') {
      calendarId = this.configService.get<string>('ZOHO_CALENDAR_ID');
    }

    if (calendar === 'tnk_store') {
      calendarId = this.configService.get<string>('ZOHO_TNK_STORE_CALENDAR_ID');
    }

    if (!calendarId) {
      throw new HttpException(
        `Calendário "${calendar}" não configurado no Render`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return calendarId;
  }

  private normalizeCalendar(calendar?: string): CalendarKey {
    if (calendar === 'personal') return 'personal';
    if (calendar === 'tnk_store' || calendar === undefined) return 'tnk_store';
    throw new HttpException('Calendário inválido.', HttpStatus.BAD_REQUEST);
  }

  private getEventDuration(
    start?: string | null,
    end?: string | null,
  ): string | undefined {
    if (!start || !end) return undefined;

    const startDate = new Date(start);
    const endDate = new Date(end);

    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      return undefined;
    }

    const diffMs = endDate.getTime() - startDate.getTime();

    if (diffMs <= 0) return undefined;

    const totalMinutes = Math.floor(diffMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }

  private buildFullCalendarRRule(
    event: ZohoEvent,
    start?: string | null,
  ): string | undefined {
    if (!event.rrule || !start) return undefined;

    const startDate = new Date(start);

    if (Number.isNaN(startDate.getTime())) return event.rrule;

    const y = startDate.getFullYear();
    const m = String(startDate.getMonth() + 1).padStart(2, '0');
    const d = String(startDate.getDate()).padStart(2, '0');
    const h = String(startDate.getHours()).padStart(2, '0');
    const min = String(startDate.getMinutes()).padStart(2, '0');
    const s = String(startDate.getSeconds()).padStart(2, '0');

    return `DTSTART:${y}${m}${d}T${h}${min}${s}\nRRULE:${event.rrule}`;
  }

  private buildReminders(eventData: UpdateZohoEventDto) {
    if (!eventData.reminderEnabled) return undefined;

    const action = eventData.reminderAction || 'notification';
    const minutes = Number(eventData.reminderMinutes ?? 5);

    if (!Number.isFinite(minutes) || minutes < 0) {
      throw new HttpException(
        'O tempo do lembrete precisa ser um número válido em minutos.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return [
      {
        action,
        minutes,
      },
    ];
  }

  private buildPersonalAttendee(eventData: UpdateZohoEventDto) {
    if (!eventData.notifyPersonal) return undefined;

    const email =
      eventData.attendeeEmail?.trim() ||
      this.configService.get<string>('ZOHO_PERSONAL_NOTIFICATION_EMAIL');

    if (!email) return undefined;

    return [
      {
        email,
        permission: 1,
        attendance: 1,
      },
    ];
  }

  private optionalFields(eventData: UpdateZohoEventDto, editing = false) {
    const fields: Record<string, unknown> = {};
    if (eventData.reminderEnabled != null) {
      fields.calendar_alarm = eventData.reminderEnabled;
      if (eventData.reminderEnabled)
        fields.reminders = this.buildReminders(eventData);
      else if (editing) fields.reminders = [];
    }
    if (eventData.notifyPersonal != null) {
      const attendees = this.buildPersonalAttendee(eventData);
      if (attendees) fields.attendees = attendees;
      fields.notify_attendee = attendees ? 2 : 0;
    }
    if (eventData.isRecurring) {
      if (!eventData.repeatUntil || !eventData.daysOfWeek?.length) {
        throw new HttpException(
          'Informe os dias e o fim da repetição.',
          HttpStatus.BAD_REQUEST,
        );
      }
      const until = eventData.repeatUntil.replace(/-/g, '');
      fields.rrule = `FREQ=WEEKLY;BYDAY=${eventData.daysOfWeek.join(',')};UNTIL=${until}T235959Z`;
    }
    return fields;
  }

  private dateAndTime(startValue?: string, endValue?: string) {
    if (!startValue || !endValue) {
      throw new HttpException(
        'Informe o início e o término juntos.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const start = toZohoFormat(startValue);
    const end = toZohoFormat(endValue);
    if (end <= start) {
      throw new HttpException(
        'O término precisa ser posterior ao início.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return { timezone: 'America/Sao_Paulo', start, end };
  }

  private eventsUrl(calendarId: string) {
    return `${this.calendarApiUrl}/calendars/${calendarId}/events`;
  }

  private eventUrl(calendarId: string, eventId: string) {
    return `${this.eventsUrl(calendarId)}/${encodeEventId(eventId)}`;
  }

  private staleEvent() {
    return new HttpException(
      'O evento foi alterado. Recarregue o calendário antes de salvar.',
      HttpStatus.CONFLICT,
    );
  }

  private mapEvent(event: ZohoEvent, calendar: CalendarKey) {
    const { status, description } = readDescription(event);
    const colors: Record<string, string> = {
      Feito: '#22c55e',
      'Em andamento': '#f59e0b',
      'Não iniciado': '#64748b',
    };
    const color = Object.hasOwn(colors, status) ? colors[status] : '#6c63ff';
    const start = zohoLocalDate(event.dateandtime?.start ?? event.start);
    const end = zohoLocalDate(event.dateandtime?.end ?? event.end);
    return {
      id: event.uid,
      title: event.title,
      start,
      end,
      rrule: this.buildFullCalendarRRule(event, start),
      duration: this.getEventDuration(start, end),
      backgroundColor: color,
      borderColor: color,
      description,
      // Uma descrição com apenas [STATUS:Feito] já foi lida, mesmo sem texto.
      descriptionLoaded: Boolean(
        event.description || event.richtext_description,
      ),
      status,
      calendar,
      etag: event.etag != null ? String(event.etag) : undefined,
      isPrivate: event.isprivate === true,
      reminders: event.reminders ?? [],
      calendarAlarm: event.calendar_alarm ?? false,
      attendees: event.attendees ?? [],
    };
  }

  async getEvent(calendar: string | undefined, eventId: string) {
    const key = this.normalizeCalendar(calendar);
    const url = this.eventUrl(this.getCalendarId(key), eventId);
    try {
      const result = await this.zohoRequest<{ events?: ZohoEvent[] }>(
        // O cabeçalho +large é específico da listagem.
        { method: 'GET', url },
        true,
      );
      const rows = result.data?.events;
      const event =
        rows?.find((row) => row.uid === eventId) ??
        (rows?.length === 1 && !rows[0].uid ? rows[0] : undefined);
      if (!event) {
        throw new HttpException(
          'Evento não encontrado no Zoho.',
          HttpStatus.NOT_FOUND,
        );
      }
      // A leitura da descrição não depende da versão exigida para gravar.
      return this.mapEvent({ ...event, uid: eventId }, key);
    } catch (error) {
      throw this.toHttpException(error, 'Erro ao buscar o evento no Zoho');
    }
  }

  private async currentForWrite(
    key: CalendarKey,
    eventId: string,
    expectedEtag?: string,
    onDate?: string,
  ) {
    // Se o detalhe estiver indisponível, podemos conferir a versão diretamente
    // na agenda do dia original. Nunca confiar só no ETag enviado pelo navegador.
    let current: ReturnType<ZohoService['mapEvent']> | undefined;
    if (onDate && expectedEtag) {
      const rows = await this.getEvents(key, onDate, nextCalendarDay(onDate));
      current = rows.find((row) => row.id === eventId);
    }
    if (!current?.etag) current = await this.getEvent(key, eventId);
    if (!current.etag) {
      throw new HttpException(
        'Não foi possível confirmar a versão no Zoho. Recarregue a agenda.',
        HttpStatus.BAD_GATEWAY,
      );
    }
    if (expectedEtag && current.etag !== expectedEtag) throw this.staleEvent();
    return { ...current, etag: current.etag };
  }

  private async listWindow(
    url: string,
    range: { start: string; end: string },
    includeDescription: boolean,
    byInstance = false,
  ) {
    const res = await this.zohoRequest<{ events?: ZohoEvent[] }>(
      {
        method: 'GET',
        url,
        headers: includeDescription ? ZOHO_DETAILS : undefined,
        params: {
          range: JSON.stringify(range),
          ...(byInstance ? { byinstance: true } : {}),
          timezone: 'America/Sao_Paulo',
        },
      },
      true,
    );
    if (!Array.isArray(res.data?.events)) {
      throw new HttpException(
        'O Zoho não retornou a agenda.',
        HttpStatus.BAD_GATEWAY,
      );
    }
    return res.data.events;
  }

  private hasTime(event: ZohoEvent) {
    const start = zohoLocalDate(event?.dateandtime?.start ?? event?.start);
    const end = zohoLocalDate(event?.dateandtime?.end ?? event?.end);
    if (!start || !end || start.length !== end.length) return false;
    // Lembretes de dia inteiro não ocupam uma entrevista.
    return start.length === 10 ? end >= start : end > start;
  }

  private async availabilityWindow(
    url: string,
    range: { start: string; end: string },
    rows: ZohoEvent[],
  ) {
    rows = rows.filter((row) => !isEmptyListMarker(row));
    const incomplete = rows.filter((row) => !this.hasTime(row));
    if (!incomplete.length) return rows;

    // Uma segunda leitura por ocorrência é independente da lista de séries.
    // Nunca descartar horários já recebidos, nem associar eventos pelo título.
    console.warn(`ZOHO AVAIL: item incompleto (${eventShape(incomplete[0])})`);
    const occurrences = (await this.listWindow(url, range, false, true)).filter(
      (row) => !isEmptyListMarker(row),
    );
    const confirmed =
      occurrences.every((row) => this.hasTime(row)) &&
      incomplete.every((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
        if (typeof row.uid === 'string' && row.uid.trim()) {
          return occurrences.some((item) => item.uid === row.uid);
        }
        // Metadados do calendário sem indício de compromisso. Só aceitar
        // quando a leitura por ocorrência tiver confirmado a janela inteira.
        return Object.keys(row).every((key) =>
          ['caluid', 'calid', 'timezone', 'range'].includes(key),
        );
      });
    if (!confirmed) {
      console.warn(
        `ZOHO AVAIL: janela sem confirmação (${eventShape(occurrences[0])})`,
      );
      throw new HttpException(
        'O Zoho não confirmou os horários ocupados.',
        HttpStatus.BAD_GATEWAY,
      );
    }
    // As ocorrências de uma série têm o mesmo UID. Preservar cada horário
    // e não expandir novamente a recorrência devolvida pelo Zoho.
    const complete = rows.filter((row) => this.hasTime(row));
    const sameSlot = (row: ZohoEvent, item: ZohoEvent) =>
      row.uid === item.uid &&
      (row.dateandtime?.start ?? row.start) ===
        (item.dateandtime?.start ?? item.start) &&
      (row.dateandtime?.end ?? row.end) === (item.dateandtime?.end ?? item.end);
    return [
      ...complete,
      ...occurrences
        .filter((row) => !complete.some((item) => sameSlot(row, item)))
        .map((row) => ({ ...row, rrule: undefined })),
    ];
  }

  async getEvents(
    calendar?: string,
    from?: string,
    to?: string,
    purpose: 'calendar' | 'availability' = 'calendar',
  ) {
    const key = this.normalizeCalendar(calendar);
    const url = this.eventsUrl(this.getCalendarId(key));
    try {
      const events = new Map<string, ZohoEvent>();
      const busy: ReturnType<ZohoService['mapEvent']>[] = [];
      const withNotes = purpose === 'calendar';
      const hasUid = (row: ZohoEvent) =>
        typeof row?.uid === 'string' && row.uid.trim().length > 0;
      for (const range of eventRanges(from, to)) {
        let rows = await this.listWindow(url, range, withNotes);
        if (!withNotes) {
          rows = await this.availabilityWindow(url, range, rows);
        }
        // A resposta detalhada pode conter itens sem UID. Tentar uma única
        // leitura comum da mesma janela. Nunca associar por título ou posição.
        if (withNotes && rows.some((row) => !hasUid(row))) {
          const basic = await this.listWindow(url, range, false);
          const detailed = rows.filter(hasUid);
          const identified = basic.filter(hasUid);
          console.info(
            `ZOHO LIST: com UID (detalhada) ${detailed.length}/${rows.length}, (normal) ${identified.length}/${basic.length}`,
          );
          rows = [...detailed, ...identified];
        }
        for (const event of rows) {
          if (!withNotes) {
            // A consulta pública usa só horário, repetição e o título que
            // identifica os pedidos pendentes. Não copiar notas ou contatos.
            busy.push(
              this.mapEvent(
                {
                  uid: hasUid(event) ? event.uid : '',
                  title: hasUid(event) ? event.title : 'Ocupado',
                  dateandtime: event.dateandtime,
                  start: event.start,
                  end: event.end,
                  rrule: event.rrule,
                },
                key,
              ),
            );
            continue;
          }
          if (!hasUid(event)) continue;
          // Uma série ou um evento longo pode aparecer nas duas janelas.
          const previous = events.get(event.uid);
          if (!previous || (!previous.description && event.description))
            events.set(event.uid, event);
        }
      }
      return Array.from(events.values(), (event) =>
        this.mapEvent(event, key),
      ).concat(busy);
    } catch (error) {
      throw this.toHttpException(error, 'Erro ao buscar eventos do Zoho');
    }
  }

  // O resumo da gravação pode omitir a descrição. Verifique uma vez pelo
  // identificador, sem jamais repetir o POST ou criar um segundo pedido.
  private async checkDescription(
    key: CalendarKey,
    saved: ZohoEvent | undefined,
    expected: string,
    eventId = saved?.uid,
  ): Promise<string | undefined> {
    const wanted = readDescription({ description: expected });
    const matches = (value: typeof wanted) =>
      value.status === wanted.status &&
      value.description.trimEnd() === wanted.description.trimEnd();
    if (
      saved?.uid === eventId &&
      saved?.description &&
      matches(readDescription(saved))
    )
      return;
    if (eventId) {
      try {
        if (matches(await this.getEvent(key, eventId))) return;
      } catch {
        // A gravação já foi aceita. Avisar sem incentivar o reenvio.
      }
    }
    return 'O Zoho recebeu o evento, mas não confirmou a descrição. Confira o calendário antes de tentar de novo.';
  }

  async createEvent(calendar: string | undefined, eventData: ZohoEventDto) {
    const calendarKey = this.normalizeCalendar(calendar);
    const calendarId = this.getCalendarId(calendarKey);

    try {
      const eventObj = {
        title: eventData.title,
        description: eventDescription(
          eventData.status || 'Agendado',
          eventData.description ?? '',
        ),
        dateandtime: this.dateAndTime(eventData.start, eventData.end),
        calendar_alarm: false,
        notify_attendee: 0,
        ...this.optionalFields(eventData),
      };

      const params = new URLSearchParams();
      params.append('eventdata', JSON.stringify(eventObj));

      // idempotent = false: não repetimos a criação para não duplicar eventos.
      const response = await this.zohoRequest<{ events?: ZohoEvent[] }>(
        {
          method: 'POST',
          url: this.eventsUrl(calendarId),
          data: params,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
        false,
      );

      const warning = await this.checkDescription(
        calendarKey,
        response.data?.events?.[0],
        eventObj.description,
      );
      return {
        warning,
        message: warning ?? 'Evento criado com sucesso no Zoho',
        calendar: calendarKey,
        data: response.data,
      };
    } catch (error) {
      throw this.toHttpException(error, 'Erro ao criar evento no Zoho');
    }
  }

  async updateEvent(
    calendar: string | undefined,
    eventId: string,
    eventData: UpdateZohoEventDto,
    onDate?: string,
  ) {
    const calendarKey = this.normalizeCalendar(calendar);
    const calendarId = this.getCalendarId(calendarKey);

    try {
      const current = await this.currentForWrite(
        calendarKey,
        eventId,
        eventData.etag,
        onDate,
      );

      // Clientes antigos copiavam o aviso de descrição ausente para o formulário.
      // Uma string vazia explícita, por outro lado, significa apagar o texto.
      const description =
        eventData.description === LEGACY_PLACEHOLDER && !eventData.etag
          ? current.description
          : (eventData.description ?? current.description);
      const status = eventData.status || current.status;
      const patch = this.optionalFields(eventData, true);
      if (eventData.title != null && eventData.title !== current.title)
        patch.title = eventData.title;
      if (
        status !== current.status &&
        eventData.description == null &&
        !current.descriptionLoaded
      ) {
        throw new HttpException(
          'Carregue a descrição antes de alterar o status.',
          HttpStatus.CONFLICT,
        );
      }
      if (
        description !== current.description ||
        status !== current.status ||
        (!current.descriptionLoaded &&
          eventData.description != null &&
          eventData.status != null)
      ) {
        patch.description = eventDescription(status, description);
      }
      if (eventData.start != null || eventData.end != null) {
        const dates = this.dateAndTime(eventData.start, eventData.end);
        if (
          !current.start ||
          !current.end ||
          dates.start !== toZohoFormat(current.start) ||
          dates.end !== toZohoFormat(current.end)
        ) {
          patch.dateandtime = dates;
        }
      }

      let warning: string | undefined;
      if (Object.keys(patch).length) {
        // PATCH preserva campos ausentes (participantes, séries, lembretes etc.).
        // O Zoho espera o parâmetro eventdata codificado uma única vez.
        const result = await this.zohoRequest<{ events?: ZohoEvent[] }>(
          {
            method: 'PATCH',
            url: this.eventUrl(calendarId, eventId),
            params: new URLSearchParams({ eventdata: JSON.stringify(patch) }),
            headers: { ETag: current.etag },
          },
          false,
        );
        if (typeof patch.description === 'string') {
          warning = await this.checkDescription(
            calendarKey,
            result.data?.events?.[0],
            patch.description,
            eventId,
          );
        }
      }

      return {
        warning,
        message: warning ?? 'Evento atualizado com sucesso',
        calendar: calendarKey,
      };
    } catch (error) {
      throw this.toHttpException(error, 'Erro ao atualizar evento');
    }
  }

  async deleteEvent(
    calendar: string | undefined,
    eventId: string,
    expectedEtag?: string,
    onDate?: string,
  ) {
    const calendarKey = this.normalizeCalendar(calendar);
    const calendarId = this.getCalendarId(calendarKey);

    try {
      const eventUrl = this.eventUrl(calendarId, eventId);
      const { etag } = await this.currentForWrite(
        calendarKey,
        eventId,
        expectedEtag,
        onDate,
      );

      await this.zohoRequest(
        { method: 'DELETE', url: eventUrl, headers: { ETag: etag } },
        true,
      );

      return {
        message: 'Evento deletado com sucesso',
        calendar: calendarKey,
      };
    } catch (error) {
      throw this.toHttpException(error, 'Erro ao deletar evento');
    }
  }
}
