/* eslint-disable @typescript-eslint/unbound-method -- Inspecionamos os metadados das referências, sem chamar os métodos. */
import 'reflect-metadata';
import {
  ConflictException,
  type ExecutionContext,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PrismaService } from '../../prisma/prisma.service';
import { StudioGuard } from './access';
import { StudioController } from './studio.controller';
import { SalesDto } from './studio.dto';
import { ZohoController } from '../zoho/zoho.controller';
import { MetricsController } from '../metrics/metrics.controller';
import { BookingAdminController } from '../booking/booking.controller';

describe('Acesso aos módulos do estúdio', () => {
  const findUnique = jest.fn();
  const db = { user: { findUnique } } as unknown as PrismaService;
  const guard = new StudioGuard(new Reflector(), db);
  function check(
    handler: unknown,
    controller: unknown = StudioController,
    calendar?: string,
    role = 'USER',
  ) {
    const context = {
      getClass: () => controller,
      getHandler: () => handler,
      switchToHttp: () => ({
        getRequest: () => ({ query: { calendar }, user: { role, userId: 42 } }),
      }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  }
  const methods = StudioController.prototype;
  it('revalida a permissão na mesma sessão e mantém as outras áreas fechadas', async () => {
    const access = { role: 'USER', studioGrant: { scopes: ['sales'] } };
    findUnique.mockResolvedValue(access);
    expect(await check(methods.client)).toBe(true);
    expect(await check(methods.sales)).toBe(true);
    expect(await check(methods.projects)).toBe(false);
    expect(await check(methods.grant)).toBe(false);
    expect(
      await check(
        BookingAdminController.prototype.pending,
        BookingAdminController,
      ),
    ).toBe(false);
    expect(
      await check(MetricsController.prototype.getYoutube, MetricsController),
    ).toBe(false);
    findUnique.mockResolvedValue({ role: 'USER', studioGrant: null });
    expect(await check(methods.sales)).toBe(false);
    expect(
      await check(methods.sales, StudioController, undefined, 'ADMIN'),
    ).toBe(false);
  });
  it('só libera o planejamento compartilhado quando o calendário é explícito', async () => {
    findUnique.mockResolvedValue({
      role: 'USER',
      studioGrant: { scopes: ['planner'] },
    });
    for (const calendar of [undefined, 'personal', 'tnk_store']) {
      expect(
        await check(
          ZohoController.prototype.getEvents,
          ZohoController,
          calendar,
        ),
      ).toBe(calendar === 'tnk_store');
    }
    findUnique.mockResolvedValue({ role: 'ADMIN' });
    expect(
      await check(
        ZohoController.prototype.getEvents,
        ZohoController,
        'personal',
        'ADMIN',
      ),
    ).toBe(true);
  });
  it('consulta apenas User para o administrador, sem perder a validação do papel', async () => {
    findUnique.mockResolvedValue({ role: 'ADMIN' });
    for (const [handler, controller] of [
      [BookingAdminController.prototype.pending, BookingAdminController],
      [MetricsController.prototype.getYoutube, MetricsController],
      [ZohoController.prototype.getEvents, ZohoController],
    ]) {
      expect(await check(handler, controller, 'personal', 'ADMIN')).toBe(true);
      expect(findUnique).toHaveBeenLastCalledWith({
        where: { id: 42 },
        select: { role: true, studioGrant: false },
      });
    }
    findUnique.mockResolvedValue({ role: 'USER' });
    expect(
      await check(
        ZohoController.prototype.getEvents,
        ZohoController,
        'personal',
        'ADMIN',
      ),
    ).toBe(false);
  });
  it('exige titularidade e versão na atualização da aprovação', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const api = new StudioController({
      studioProject: { updateMany },
    } as unknown as PrismaService);
    await expect(
      api.approve({ user: { role: 'USER', userId: 42 } }, 9, { version: 3 }),
    ).rejects.toThrow(ConflictException);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 9,
        version: 3,
        clientId: 42,
        status: { in: ['REVIEW', 'CHANGES'] },
      },
      data: { status: 'APPROVED' },
    });
  });
  it('recusa lançamentos inválidos dentro de um lote de vendas', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const sale = {
      label: 'Pack',
      channel: 'Plugins',
      reference: 'pack-1',
      soldAt: '2026-12-20',
      currency: 'USD',
      amount: 4000,
      cost: 200,
    };
    const input = (row: object) =>
      pipe.transform(
        { sales: [sale, row] },
        { type: 'body', metatype: SalesDto },
      );
    await expect(
      input({ ...sale, reference: 'pack-2' }),
    ).resolves.toBeDefined();
    for (const change of [
      { amount: 0.5 },
      { cost: -1 },
      { currency: 'OTHER' },
      { soldAt: '2026-02-30' },
      { id: 1 },
    ])
      await expect(input({ ...sale, ...change })).rejects.toThrow();
  });
  it('impede publicar um checkout fora das lojas aceitas', () => {
    const api = new StudioController(db);
    expect(() =>
      api.addEntry({
        kind: 'plugin',
        url: 'https://gumroad.com.example.org/item',
        cover: 'https://example.org/x',
        title: 'Pack',
        description: 'Pack',
      }),
    ).toThrow();
  });
});
