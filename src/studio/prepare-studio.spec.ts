import { Logger } from '@nestjs/common';
import { prepareStudio } from './prepare-studio';

describe('Atualização de um banco com o esquema anterior', () => {
  const setup = () => {
    const read = jest.fn();
    const execute = jest.fn().mockResolvedValue(0);
    const db = { $queryRaw: read, $executeRawUnsafe: execute };
    return { read, execute, db };
  };
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
  it('deixa o banco intacto quando todas as tabelas existem', async () => {
    const { read, execute, db } = setup();
    read.mockResolvedValue([{ ready: true }]);
    expect(await prepareStudio(db)).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });
  it('executa o SQL fixo uma vez e verifica o resultado', async () => {
    const { read, execute, db } = setup();
    read
      .mockResolvedValueOnce([{ ready: false }])
      .mockResolvedValue([{ ready: true }]);
    expect(await prepareStudio(db)).toBe(true);
    expect(await prepareStudio(db)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
    );
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining('CREATE TABLE IF NOT EXISTS "StudioGrant"'),
    );
    expect(execute).not.toHaveBeenCalledWith(
      expect.stringMatching(/\b(DROP|TRUNCATE|DELETE FROM|ALTER TABLE)\b/i),
    );
  });
  it('não declara sucesso quando a atualização falha', async () => {
    const { read, execute, db } = setup();
    read.mockResolvedValue([{ ready: false }]);
    execute.mockRejectedValueOnce(new Error('DDL recusado'));
    expect(await prepareStudio(db)).toBe(false);
    expect(await prepareStudio(db)).toBe(false);
  });
});
