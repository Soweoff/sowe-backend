import { Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaService } from '../../prisma/prisma.service';

type Db = Pick<PrismaService, '$queryRaw' | '$executeRawUnsafe'>;

// A API e a consulta usam o mesmo search_path da conexão Prisma.
async function ready(db: Db): Promise<boolean> {
  const [result] = await db.$queryRaw<{ ready: boolean }[]>`
    SELECT count(*) = 7 AS ready
    FROM pg_catalog.pg_tables
    WHERE schemaname = current_schema()
      AND tablename IN (
        'StudioGrant', 'StudioProject', 'StudioFeedback', 'StudioSale',
        'StudioMeeting', 'StudioEntry', 'StudioSelection'
      )`;
  return result?.ready === true;
}

export async function prepareStudio(db: Db): Promise<boolean> {
  const log = new Logger('StudioSchema');
  try {
    if (!(await ready(db))) {
      // Arquivo SQL fixo e versionado. Nenhum valor de requisição ou ambiente é
      // interpolado. Um único DO com lock e CREATE ... IF NOT EXISTS.
      const sql = await readFile(
        join(process.cwd(), 'prisma', 'studio.sql'),
        'utf8',
      );
      await db.$executeRawUnsafe(sql);
      if (!(await ready(db))) throw new Error('Schema incompleto');
      log.log('Migração aditiva Studio v1 aplicada.');
    }
    log.log('Studio v1 pronto (7/7 tabelas).');
    return true;
  } catch (error) {
    // Uma permissão DDL ausente não deve paralisar o calendário e as métricas.
    const code =
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : 'setup';
    log.error(
      `Studio v1 incompleto (${code}). Verifique a migração prisma/studio.sql antes de liberar o portal.`,
    );
    return false;
  }
}
