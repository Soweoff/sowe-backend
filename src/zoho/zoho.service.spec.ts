import { ConfigService } from '@nestjs/config';
import axios, { type AxiosRequestConfig } from 'axios';
import { ZohoController } from './zoho.controller';
import { ZohoService } from './zoho.service';
import { eventRanges, readDescription, zohoLocalDate } from './zoho.events';
import { BookingService } from '../booking/booking.service';
import { expandBusy } from '../booking/booking.utils';

const id = 'teste@zoho.com';
const notes =
  'Contato: ana@example.org\nAssunto: Edição & VFX + 3D\nPedido feito pelo site';
const event = {
  uid: id,
  title: '⏳ PENDENTE · Ana',
  description: '[STATUS:Pendente] \n\n' + notes,
  dateandtime: { start: '20261222T090000-0300', end: '20261222T100000-0300' },
  etag: '123',
};
const edit = {
  title: 'Nova reunião',
  start: '2026-12-22T09:00',
  end: '2026-12-22T10:00',
};

function setup() {
  const zoho = new ZohoService(
    new ConfigService({
      ZOHO_CALENDAR_ID: 'personal-test',
      ZOHO_TNK_STORE_CALENDAR_ID: 'store-test',
      ZOHO_CALENDAR_API_URL: 'https://example.invalid',
    }),
  );
  jest.spyOn(zoho, 'getAccessToken').mockResolvedValue('mock');
  const request = jest.spyOn(axios, 'request');
  request.mockRejectedValue(new Error('Chamada inesperada'));
  const reply = (...events: object[]) =>
    request.mockResolvedValueOnce({ data: { events } });
  const sent = () => {
    const config: AxiosRequestConfig = request.mock.calls.at(-1)![0];
    const form = (config.data ?? config.params) as URLSearchParams;
    return JSON.parse(form.get('eventdata')!) as Record<string, unknown>;
  };
  return { zoho, booking: new BookingService(zoho), request, reply, sent };
}

afterEach(() => jest.restoreAllMocks());

describe('Descrições no Zoho', () => {
  it.each(['tnk_store', 'personal'])(
    'mantém a grade de seis semanas de %s quando uma janela inclui um item sem UID',
    async (calendar) => {
      const { zoho, request, reply } = setup();
      reply(event);
      reply({});
      reply({});
      const rows = await zoho.getEvents(calendar, '2026-11-29', '2027-01-10');
      expect(rows).toMatchObject([{ id, description: notes }]);
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls[2][0].params).toEqual(
        request.mock.calls[1][0].params,
      );
      expect(request.mock.calls[2][0].headers?.Accept).toBeUndefined();
    },
  );

  it('recupera IDs na leitura normal sem misturar descrições de eventos com mesmo título', async () => {
    const { zoho, reply } = setup();
    reply({ ...event, uid: undefined, description: 'Não copiar' }, event);
    reply(
      { ...event, uid: 'outro', description: undefined },
      { ...event, description: undefined },
      {},
    );
    expect(await zoho.getEvents('personal')).toMatchObject([
      { id, description: notes },
      { id: 'outro', description: '', descriptionLoaded: false },
    ]);
  });

  it('um horário sem UID permanece ocupado sem expor um alvo para edição', async () => {
    const { zoho, reply } = setup();
    const row = { ...event, uid: undefined };
    reply(row);
    reply(row);
    expect(await zoho.getEvents('personal')).toEqual([]);
    reply(row, {});
    const slots = await zoho.getEvents(
      'personal',
      '2026-12-22',
      '2026-12-23',
      'availability',
    );
    expect(slots).toMatchObject([
      { id: '', title: 'Ocupado', description: '' },
    ]);
    expect(expandBusy(slots, '2026-12-22', '2026-12-22')).toEqual([
      { start: edit.start, end: edit.end },
    ]);
  });

  it('recusa disponibilidade se um compromisso vier sem UID nem horário utilizável', async () => {
    const { zoho, reply } = setup();
    reply({ title: 'Evento incompleto' });
    await expect(
      zoho.getEvents('personal', '2026-12-22', '2026-12-23', 'availability'),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('reconhece a mensagem de janela vazia sem ignorar uma reserva na mesma resposta', async () => {
    const { zoho, reply, request } = setup();
    reply({ message: 'No events found.' });
    expect(
      await zoho.getEvents(
        'personal',
        '2026-12-22',
        '2026-12-23',
        'availability',
      ),
    ).toEqual([]);
    reply({ msg: 'No Events Found' }, event);
    const busy = await zoho.getEvents(
      'personal',
      '2026-12-22',
      '2026-12-23',
      'availability',
    );
    expect(busy).toMatchObject([{ id, title: event.title, description: '' }]);
    expect(expandBusy(busy, '2026-12-22', '2026-12-22')).toEqual([
      { start: edit.start, end: edit.end },
    ]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('confirma metadados sem evento por ocorrência, sem descartar horários já conhecidos', async () => {
    const { zoho, request, reply } = setup();
    reply({ caluid: 'calendar' }, event);
    reply();
    const slots = await zoho.getEvents(
      'personal',
      '2026-12-22',
      '2026-12-23',
      'availability',
    );
    expect(request.mock.calls[1][0].params).toEqual({
      ...request.mock.calls[0][0].params,
      byinstance: true,
    });
    expect(slots).toMatchObject([{ id, start: '2026-12-22T09:00:00' }]);
  });

  it('não descarta outra ocorrência do mesmo UID ao conciliar as duas consultas', async () => {
    const { zoho, reply } = setup();
    reply({ caluid: 'calendar' }, event);
    reply(event, {
      ...event,
      dateandtime: { start: '20261223T090000', end: '20261223T100000' },
    });
    const busy = await zoho.getEvents(
      'personal',
      '2026-12-22',
      '2026-12-24',
      'availability',
    );
    expect(busy.map((item) => item.start)).toEqual([
      '2026-12-22T09:00:00',
      '2026-12-23T09:00:00',
    ]);
  });

  it('mantém duas ocorrências com o mesmo UID na confirmação de uma série sem datas', async () => {
    const { zoho, reply } = setup();
    reply({ uid: id });
    reply(event, {
      ...event,
      dateandtime: { start: '20261223T090000', end: '20261223T100000' },
    });
    const slots = await zoho.getEvents(
      'personal',
      '2026-12-22',
      '2026-12-24',
      'availability',
    );
    expect(expandBusy(slots, '2026-12-22', '2026-12-23')).toEqual([
      { start: edit.start, end: edit.end },
      { start: '2026-12-23T09:00', end: '2026-12-23T10:00' },
    ]);
  });

  it.each([
    {
      uid: id,
      dateandtime: { start: '20261222T100000', end: '20261222T090000' },
    },
    { title: 'Privado', message: 'No events found' },
    { error: 'access denied' },
    { message: 'Unavailable' },
    { message: 'No events found', status: 'error' },
    { uid: 'sem-inicio', end: '20261223T110000' },
    { start: '20261223T110000' },
    { title: 'Novo compromisso' },
  ])('não libera horário com resposta incompleta ou erro %#', async (bad) => {
    const { reply, booking } = setup();
    reply(bad);
    reply();
    await expect(booking.getSlots()).rejects.toMatchObject({ status: 502 });
  });

  it('bloqueia a gravação se a segunda consulta não confirmar a janela', async () => {
    const { reply, booking, request } = setup();
    reply({ caluid: 'calendar' });
    reply({ message: 'Erro de leitura' });
    await expect(
      booking.request({
        name: 'Ana',
        contact: 'ana@example.org',
        start: edit.start,
      }),
    ).rejects.toMatchObject({ status: 502 });
    expect(request.mock.calls.map(([config]) => config.method)).toEqual([
      'GET',
      'GET',
    ]);
  });

  it('pede descrição e recupera texto e status na listagem', async () => {
    const { zoho, request } = setup();
    request.mockImplementationOnce((config) =>
      Promise.resolve({
        data: {
          events: [
            config.headers?.Accept === 'application/json+large'
              ? event
              : { ...event, description: undefined },
          ],
        },
      }),
    );
    const [row] = await zoho.getEvents('personal');
    expect(row).toMatchObject({ description: notes, status: 'Pendente' });
  });

  it('não converte ausência de texto em uma mensagem do painel', async () => {
    const { zoho, reply } = setup();
    reply({ ...event, description: undefined });
    const [row] = await zoho.getEvents('tnk_store');
    expect(row.description ?? '').toBe('');
  });

  it('preserva contato, assunto e lembretes ao aprovar', async () => {
    const { booking, request, reply, sent } = setup();
    reply(event);
    reply(event);
    reply({ ...event, description: '[STATUS:Agendado] \n\n' + notes });
    expect((await booking.approve(id)).warning).toBeUndefined();
    expect(sent()).toEqual({
      title: 'Reunião · Ana',
      description: '[STATUS:Agendado] \n\n' + notes,
    });
    expect(request.mock.calls.at(-1)![0].method).toBe('PATCH');
  });

  it('impede aprovação sem recuperar o contato', async () => {
    const { booking, reply, request } = setup();
    reply({ ...event, description: undefined });
    await expect(booking.approve(id)).rejects.toMatchObject({ status: 409 });
    expect(request.mock.calls.every(([req]) => req.method === 'GET')).toBe(
      true,
    );
  });

  it('não envia uma descrição fictícia em uma troca de título', async () => {
    const { zoho, reply, sent } = setup();
    reply(event);
    reply(event);
    await zoho.updateEvent('personal', id, {
      ...edit,
      description: 'Sem descrição adicional',
    });
    expect(sent()).toEqual({ title: edit.title });
  });
});

describe('Integração do calendário com o painel e o agendamento público', () => {
  it('preserva quebras, acentos, símbolos e uma marca escrita pelo usuário', async () => {
    const { zoho, reply, sent, request } = setup();
    const description =
      'Olá! 🎬 + 3D & 50%\n[STATUS: exemplo] #1\n  Novo roteiro';
    reply({ ...event, description: '[STATUS:Feito] \n\n' + description });
    const result = await zoho.createEvent('personal', {
      ...edit,
      description,
      status: 'Feito',
    });
    expect(result.warning).toBeUndefined();
    expect(sent().description).toBe('[STATUS:Feito] \n\n' + description);
    expect(request.mock.calls[0][0].method).toBe('POST');
    expect(
      readDescription({ description: String(sent().description) }),
    ).toEqual({ status: 'Feito', description });
  });

  it('confere os detalhes quando a resposta de criação omite a descrição', async () => {
    const { zoho, reply, request } = setup();
    reply({ uid: id });
    reply(event);
    const result = await zoho.createEvent('tnk_store', {
      ...edit,
      status: 'Pendente',
      description: notes,
    });
    expect(result.warning).toBeUndefined();
    expect(request.mock.calls.map(([config]) => config.method)).toEqual([
      'POST',
      'GET',
    ]);
    expect(request.mock.calls[1][0].url).toBe(
      'https://example.invalid/calendars/store-test/events/teste@zoho.com',
    );
    expect(request.mock.calls[1][0].headers?.Accept).toBeUndefined();
  });

  it('avisa sobre divergência sem repetir a criação', async () => {
    const { zoho, reply, request } = setup();
    reply({ uid: id });
    reply({ ...event, description: undefined });
    const result = await zoho.createEvent('personal', {
      ...edit,
      description: notes,
    });
    expect(result.warning).toContain('não confirmou');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('altera somente a descrição editada, mantendo status e versão', async () => {
    const { zoho, reply, request, sent } = setup();
    reply(event);
    reply({ ...event, description: '[STATUS:Pendente] \n\nAtualização & 3D' });
    await zoho.updateEvent('personal', id, {
      ...edit,
      title: event.title,
      description: 'Atualização & 3D',
      etag: '123',
    });
    expect(sent()).toEqual({
      description: '[STATUS:Pendente] \n\nAtualização & 3D',
    });
    expect(request.mock.calls[1][0].headers?.ETag).toBe('123');
  });

  it('permite limpar o texto explicitamente sem perder o status', async () => {
    const { zoho, reply, sent } = setup();
    reply(event);
    reply({ ...event, description: '[STATUS:Pendente]' });
    await zoho.updateEvent('personal', id, {
      ...edit,
      title: event.title,
      description: '',
    });
    expect(sent()).toEqual({ description: '[STATUS:Pendente] \n\n' });
  });

  it('evita atualizar com uma versão desatualizada', async () => {
    const { zoho, reply, request } = setup();
    reply(event);
    await expect(
      zoho.updateEvent('personal', id, { ...edit, etag: '122' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('não aprova quando a consulta falha nem recusa um pedido já confirmado', async () => {
    const { booking, reply, request } = setup();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    request.mockRejectedValueOnce({ response: { status: 404 } });
    await expect(booking.approve(id)).rejects.toMatchObject({ status: 404 });
    reply({ ...event, title: 'Reunião · Ana' });
    await expect(booking.reject(id)).rejects.toMatchObject({ status: 404 });
    expect(request.mock.calls.map(([config]) => config.method)).toEqual([
      'GET',
      'GET',
    ]);
  });

  it('recupera o contato pelo detalhe quando a lista vem incompleta', async () => {
    const { booking, reply, request } = setup();
    reply({ ...event, description: undefined });
    reply();
    reply(event);
    expect(await booking.listPending()).toMatchObject([
      { id, contact: 'ana@example.org', subject: 'Edição & VFX + 3D' },
    ]);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('lê texto rico e normaliza CRLF sem renderizar HTML', () => {
    expect(
      readDescription({
        richtext_description:
          '<div>[STATUS:Feito]<br><br>Olá &amp; ação</div><div>Vídeo</div>',
      }),
    ).toEqual({ status: 'Feito', description: 'Olá & ação\nVídeo' });
    expect(
      readDescription({
        description: '[STATUS:Feito] \r\n\r\nAnotação\r\nlinha 2',
      }).description,
    ).toBe('Anotação\nlinha 2');
  });

  it('mantém uma única série nas 6 semanas do calendário', async () => {
    const { zoho, reply, request } = setup();
    reply(event);
    reply(event);
    expect(
      await zoho.getEvents('personal', '2026-12-01', '2027-01-12'),
    ).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(eventRanges('2026-12-01', '2027-01-12')).toEqual([
      { start: '20261201T030000Z', end: '20270101T025959Z' },
      { start: '20270101T030000Z', end: '20270112T025959Z' },
    ]);
    expect(zohoLocalDate('20261222T120000Z')).toBe('2026-12-22T09:00:00');
    expect(zohoLocalDate('20261222T090000-0300')).toBe('2026-12-22T09:00:00');
  });

  it('recusa intervalo inválido e resposta malformada em vez de liberar horários', async () => {
    const { zoho, request, booking } = setup();
    await expect(
      zoho.getEvents('personal', '2026-02-30', '2026-03-02'),
    ).rejects.toMatchObject({ status: 400 });
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ data: { error: 'INVALID_REQUEST' } });
    await expect(booking.getSlots()).rejects.toMatchObject({ status: 502 });
  });

  it('não expõe contato da agenda pessoal, convidados ou detalhes privados ao usuário', async () => {
    const { zoho, reply } = setup();
    const controller = new ZohoController(zoho);
    const privateEvent = {
      ...event,
      attendees: [{ email: 'teste@example.org' }],
    };
    reply(privateEvent);
    reply(privateEvent);
    reply({ ...privateEvent, isprivate: true });
    const [row] = await controller.getEvents(
      { user: { role: 'USER' } },
      'personal',
    );
    expect(JSON.stringify(row)).not.toMatch(
      /Ana|example.org|Contato|attendees|etag/,
    );
    const [full] = await controller.getEvents(
      { user: { role: 'ADMIN' } },
      'personal',
    );
    expect(full.description).toBe(notes);
    const [restricted] = await controller.getEvents(
      { user: { role: 'USER' } },
      'tnk_store',
    );
    expect(restricted.description).toBeUndefined();
  });
});

describe('Edições parciais no Zoho', () => {
  const day = '2026-12-22';
  const summary = { ...event, description: undefined };

  it('distingue um evento Feito sem notas de uma lista que omitiu a descrição', async () => {
    const { zoho, reply } = setup();
    reply(
      { ...event, description: '[STATUS:Feito] \n\n' },
      { ...summary, uid: 'outro' },
    );
    expect(await zoho.getEvents('personal')).toMatchObject([
      { status: 'Feito', description: '', descriptionLoaded: true },
      { description: '', descriptionLoaded: false },
    ]);
  });

  it('lê a descrição sem ETag, mas exige uma versão para gravar ou excluir', async () => {
    const { zoho, reply, request } = setup();
    const unversioned = { ...event, etag: undefined };
    reply(unversioned);
    expect((await zoho.getEvent('personal', id)).description).toBe(notes);
    reply(unversioned);
    await expect(zoho.updateEvent('personal', id, edit)).rejects.toMatchObject({
      status: 502,
    });
    reply(unversioned);
    await expect(zoho.deleteEvent('personal', id)).rejects.toMatchObject({
      status: 502,
    });
    expect(
      request.mock.calls.every(([config]) => config.method === 'GET'),
    ).toBe(true);
  });

  it('mantém a identificação da consulta direta e rejeita outro UID', async () => {
    const { zoho, reply } = setup();
    reply({ ...event, uid: undefined });
    expect(await zoho.getEvent('personal', id)).toMatchObject({
      id,
      description: notes,
    });
    reply({ ...event, uid: 'outro' });
    await expect(
      zoho.deleteEvent('personal', id, event.etag),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('edita só o título se o detalhe falhar, conferindo a agenda do dia original', async () => {
    const { zoho, reply, request, sent } = setup();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    request.mockRejectedValueOnce({ response: { status: 400 } });
    await expect(zoho.getEvent('personal', id)).rejects.toMatchObject({
      status: 400,
    });
    reply({ ...event, uid: 'outro', etag: '456' }, summary);
    reply(event);
    const controller = new ZohoController(zoho);
    await controller.updateEvent(
      'personal',
      id,
      { title: edit.title, etag: '123' },
      day,
    );
    expect(sent()).toEqual({ title: edit.title });
    expect(request.mock.calls[1][0]).toMatchObject({
      url: 'https://example.invalid/calendars/personal-test/events',
      params: {
        range: JSON.stringify({
          start: '20261222T030000Z',
          end: '20261223T025959Z',
        }),
      },
    });
    expect(request.mock.calls[2][0]).toMatchObject({
      method: 'PATCH',
      headers: { ETag: '123' },
    });
  });

  it('exclui pelo UID e versão do dia mesmo quando a lista não tem descrição', async () => {
    const { zoho, reply, request } = setup();
    reply(summary);
    reply();
    await new ZohoController(zoho).deleteEvent(
      'tnk_store',
      id,
      event.etag,
      day,
    );
    expect(request.mock.calls[1][0]).toMatchObject({
      method: 'DELETE',
      url: 'https://example.invalid/calendars/store-test/events/teste@zoho.com',
      headers: { ETag: event.etag },
    });
  });

  it('rejeita edição e exclusão se a versão do dia mudou e não envia dados', async () => {
    const { zoho, reply, request } = setup();
    reply(summary);
    await expect(
      zoho.updateEvent('personal', id, { etag: '122', title: 'A' }, day),
    ).rejects.toMatchObject({ status: 409 });
    reply(summary);
    await expect(
      zoho.deleteEvent('personal', id, '122', day),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      request.mock.calls.every(([config]) => config.method === 'GET'),
    ).toBe(true);
  });

  it('não troca o status às cegas e permite limpeza explícita de texto carregado pelo detalhe', async () => {
    const { zoho, reply, sent } = setup();
    reply(summary);
    await expect(
      zoho.updateEvent('personal', id, { etag: '123', status: 'Feito' }, day),
    ).rejects.toMatchObject({ status: 409 });
    reply(summary);
    reply({ ...event, description: '[STATUS:Agendado]' });
    await zoho.updateEvent(
      'personal',
      id,
      { etag: '123', status: 'Agendado', description: '' },
      day,
    );
    expect(sent()).toEqual({ description: '[STATUS:Agendado] \n\n' });
  });

  it('altera texto de evento de dia inteiro sem forçar novo horário ou remover recorrência', async () => {
    const { zoho, reply, sent } = setup();
    const allDay = {
      ...event,
      dateandtime: { start: '20261222', end: '20261222' },
      rrule: 'FREQ=WEEKLY;BYDAY=TU',
    };
    reply(allDay);
    reply({ ...allDay, description: '[STATUS:Pendente] \n\nNovo texto' });
    await zoho.updateEvent('personal', id, {
      description: 'Novo texto',
      etag: '123',
    });
    expect(sent()).toEqual({ description: '[STATUS:Pendente] \n\nNovo texto' });
  });

  it('não repete POST após timeout', async () => {
    const { zoho, request } = setup();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    request.mockRejectedValueOnce({ code: 'ETIMEDOUT' });
    await expect(zoho.createEvent('personal', edit)).rejects.toMatchObject({
      status: 504,
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rejeita exclusão de evento modificado após a leitura', async () => {
    const { zoho, reply, request } = setup();
    reply(event);
    await expect(zoho.deleteEvent('personal', id, '122')).rejects.toMatchObject(
      { status: 409 },
    );
    expect(request).toHaveBeenCalledTimes(1);
  });
});
