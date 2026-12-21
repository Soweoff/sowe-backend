/* eslint-disable @typescript-eslint/unbound-method -- Inspeção de metadados de funções no protótipo. */
import 'reflect-metadata';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { ZohoController } from './zoho.controller';

// Garante que as regras de acesso não sejam removidas por engano:
// leitura do TNK = autorização por módulo; alterar = só ADMIN.
describe('ZohoController access rules', () => {
  const rolesOf = (name: keyof ZohoController): unknown =>
    Reflect.getMetadata(ROLES_KEY, ZohoController.prototype[name]);

  it('requires planner access to read shared events', () => {
    expect(
      Reflect.getMetadata('studio:access', ZohoController.prototype.getEvents),
    ).toEqual(['planner']);
  });

  it.each(['getEvent', 'createEvent', 'updateEvent', 'deleteEvent'] as const)(
    '%s is ADMIN only',
    (method) => {
      expect(rolesOf(method)).toEqual(['ADMIN']);
    },
  );
});
