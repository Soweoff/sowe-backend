import { PrismaService } from '../../prisma/prisma.service';
import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ZohoService } from '../zoho/zoho.service';
import { CreateBookingDto } from './dto/create-booking.dto';
import {
  MAX_DAYS_AHEAD,
  MAX_PENDING,
  SLOT_MINUTES,
  addDaysLocal,
  approvedTitle,
  buildPendingEvent,
  expandBusy,
  generateSlots,
  isPendingEvent,
  isSlotAvailable,
  toLocalBrt,
  toPendingBooking,
} from './booking.utils';

type CalendarEvents = Awaited<ReturnType<ZohoService['getEvents']>>;
const CALENDAR = 'personal';
const EVENTS_CACHE_MS = 60 * 1000; // evita consultar o Zoho a cada visita

@Injectable()
export class BookingService {
  private eventsCache: { at: number; events: CalendarEvents } | null = null;
  // Pedidos são tratados um de cada vez: duas pessoas não pegam o mesmo horário.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly zoho: ZohoService,
    @Optional() private db?: PrismaService,
  ) {}

  // O Zoho já concluiu a operação. Nunca induzir o usuário a reenviá-la.
  private async mirror(write: (db: PrismaService) => Promise<unknown>) {
    if (!this.db) return;
    try {
      await write(this.db);
    } catch {
      Logger.warn(
        'Falha ao atualizar o histórico do pedido no portal.',
        'BookingService',
      );
    }
  }

  private async loadEvents(fresh = false): Promise<CalendarEvents> {
    const cached = this.eventsCache;
    if (!fresh && cached && Date.now() - cached.at < EVENTS_CACHE_MS) {
      return cached.events;
    }
    const today = toLocalBrt(new Date()).slice(0, 10);
    const events = await this.zoho.getEvents(
      CALENDAR,
      today,
      addDaysLocal(today, MAX_DAYS_AHEAD + 1),
      'availability',
    );
    this.eventsCache = { at: Date.now(), events };
    return events;
  }

  private busyFrom(events: CalendarEvents, nowLocal: string) {
    const today = nowLocal.slice(0, 10);
    return expandBusy(events, today, addDaysLocal(today, MAX_DAYS_AHEAD + 1));
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async getSlots() {
    const nowLocal = toLocalBrt(new Date());
    const events = await this.loadEvents();
    return {
      timezone: 'America/Sao_Paulo',
      slotMinutes: SLOT_MINUTES,
      days: generateSlots(nowLocal, this.busyFrom(events, nowLocal)),
    };
  }

  async request(dto: CreateBookingDto, clientId?: number) {
    // Campo-isca preenchido: finge que deu certo e não cria nada.
    if (dto.website?.trim()) return { ok: true };

    return this.serialize(async () => {
      const nowLocal = toLocalBrt(new Date());
      const events = await this.loadEvents(true);

      const pending = events.filter(isPendingEvent).length;
      if (pending >= MAX_PENDING) {
        throw new HttpException(
          'Há muitos pedidos em análise no momento. Tente novamente mais tarde ou chame no WhatsApp.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      if (
        !isSlotAvailable(dto.start, nowLocal, this.busyFrom(events, nowLocal))
      ) {
        throw new ConflictException(
          'Esse horário não está mais disponível. Escolha outro.',
        );
      }

      const { warning, data } = await this.zoho.createEvent(
        CALENDAR,
        buildPendingEvent(dto, nowLocal),
      );
      this.eventsCache = null;

      const eventId = data?.events?.[0]?.uid;
      if (clientId && eventId)
        await this.mirror((db) =>
          db.studioMeeting.create({
            data: {
              eventId,
              clientId,
              start: dto.start,
              subject: dto.subject ?? '',
            },
          }),
        );
      return { ok: true, warning };
    });
  }

  // ----- Administração -----

  private async findPending(id: string) {
    const event = await this.zoho.getEvent(CALENDAR, id);
    if (!isPendingEvent(event))
      throw new NotFoundException('Pedido não encontrado.');
    if (!event.etag)
      throw new ConflictException(
        'Não foi possível confirmar a versão do pedido.',
      );
    return event;
  }

  async listPending() {
    // Inclui também o mês anterior para revisar pedidos recentes já vencidos.
    const today = toLocalBrt(new Date()).slice(0, 10);
    const events = await this.zoho.getEvents(
      CALENDAR,
      addDaysLocal(today, -31),
      addDaysLocal(today, MAX_DAYS_AHEAD + 1),
    );
    const pending: ReturnType<typeof toPendingBooking>[] = [];
    for (const event of events.filter(isPendingEvent)) {
      if (!event.start || !event.end) continue;
      let description = event.description;
      if (
        !toPendingBooking({ ...event, start: event.start, end: event.end })
          .contact
      ) {
        // Só consultar detalhes se o resumo veio incompleto. Uma falha não
        // deve esconder os demais pedidos nem virar texto de um evento.
        try {
          description = (await this.findPending(event.id)).description;
        } catch (error) {
          if (error instanceof NotFoundException) continue;
          description = '';
        }
      }
      pending.push(
        toPendingBooking({
          ...event,
          description,
          start: event.start,
          end: event.end,
        }),
      );
    }
    return pending.sort((a, b) => a.start.localeCompare(b.start));
  }

  async approve(id: string) {
    const event = await this.findPending(id);
    if (!event.start || !event.end)
      throw new ConflictException('Horário incompleto no Zoho.');
    const booking = toPendingBooking({
      ...event,
      start: event.start,
      end: event.end,
    });
    if (!booking.contact) {
      throw new HttpException(
        'Não foi possível ler o contato no Zoho. Confira a descrição antes de aprovar.',
        HttpStatus.CONFLICT,
      );
    }
    const { warning } = await this.zoho.updateEvent(CALENDAR, id, {
      title: approvedTitle(booking.name),
      etag: event.etag,
      description: booking.description,
      status: 'Agendado',
    });
    this.eventsCache = null;
    await this.mirror((db) =>
      db.studioMeeting.updateMany({
        where: { eventId: id },
        data: { status: 'APPROVED' },
      }),
    );
    return { ok: true, warning };
  }

  async reject(id: string) {
    const event = await this.findPending(id);
    await this.zoho.deleteEvent(CALENDAR, id, event.etag);
    this.eventsCache = null;
    await this.mirror((db) =>
      db.studioMeeting.updateMany({
        where: { eventId: id },
        data: { status: 'DECLINED' },
      }),
    );
    return { ok: true };
  }
}
