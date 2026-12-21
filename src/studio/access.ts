import {
  Injectable,
  SetMetadata,
  CanActivate,
  ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';

export const permissions = [
  'sales',
  'projects',
  'catalog',
  'metrics',
  'requests',
  'planner',
] as const;
type Scope = (typeof permissions)[number] | 'owner' | 'self';
export const Access = (...allow: Scope[]) =>
  SetMetadata('studio:access', allow);
export interface AccountRequest {
  user: { userId: number; role: string };
  query?: { calendar?: string };
}

@Injectable()
export class StudioGuard implements CanActivate {
  constructor(
    private meta: Reflector,
    private db: PrismaService,
  ) {}
  async canActivate(ctx: ExecutionContext) {
    const allow = this.meta.getAllAndOverride<Scope[]>('studio:access', [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    const req = ctx.switchToHttp().getRequest<AccountRequest>();
    if (!allow?.length || !req.user?.userId) return false;
    const user = await this.db.user.findUnique({
      where: { id: req.user.userId },
      select: { role: true, studioGrant: { select: { scopes: true } } },
    });
    if (!user || req.user.role !== user.role) return false;
    if (user.role === 'ADMIN' || allow.includes('self')) return true;
    return allow.some(
      (key) =>
        key !== 'owner' &&
        (key !== 'planner' || req.query?.calendar === 'tnk_store') &&
        user.studioGrant?.scopes.includes(key),
    );
  }
}
