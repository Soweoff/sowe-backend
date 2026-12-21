import {
  Controller,
  Body,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Req,
  UseGuards,
  Param,
  ParseIntPipe,
  Header,
  Query,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Access, StudioGuard, type AccountRequest } from './access';
import {
  EntryDto,
  CommentDto,
  FileDto,
  GrantDto,
  ProjectDto,
  SalesDto,
  SelectionDto,
  VersionDto,
} from './studio.dto';

const summaries = { id: true, name: true, email: true };
const feedback = { orderBy: { id: 'desc' as const } };

@Controller('studio')
export class CatalogController {
  constructor(private db: PrismaService) {}
  @Get('catalog')
  @Header('Cache-Control', 'no-cache')
  async catalog() {
    const [entries, selection] = await this.db.$transaction([
      this.db.studioEntry.findMany({ orderBy: { id: 'desc' } }),
      this.db.studioSelection.findUnique({ where: { id: 1 } }),
    ]);
    return { entries, featured: selection?.featured ?? [] };
  }
}

@Controller('studio')
@UseGuards(JwtAuthGuard, StudioGuard)
export class StudioController {
  constructor(private db: PrismaService) {}
  @Access('self')
  @Get('me')
  @Header('Cache-Control', 'private, no-store')
  me(@Req() req: AccountRequest) {
    return this.db.user.findUnique({
      where: { id: req.user.userId },
      select: {
        ...summaries,
        role: true,
        studioGrant:
          req.user.role === 'ADMIN' ? false : { select: { scopes: true } },
      },
    });
  }
  @Access('owner')
  @Get('permissions')
  @Header('Cache-Control', 'private, no-store')
  permissions() {
    return this.db.user.findMany({
      where: { role: 'USER' },
      select: { ...summaries, studioGrant: { select: { scopes: true } } },
      orderBy: { name: 'asc' },
    });
  }
  @Access('owner')
  @Put('permissions/:id')
  async grant(
    @Param('id', ParseIntPipe) userId: number,
    @Body() body: GrantDto,
  ) {
    await this.checkClient(userId);
    return this.db.studioGrant.upsert({
      where: { userId },
      create: { userId, scopes: body.scopes },
      update: { scopes: body.scopes },
    });
  }
  private async checkClient(id: number) {
    const row = await this.db.user.findFirst({
      where: { id, role: 'USER' },
      select: { id: true },
    });
    if (!row)
      throw new BadRequestException(
        'Selecione uma conta de cliente cadastrada.',
      );
  }
  @Access('projects', 'sales')
  @Get('clients')
  @Header('Cache-Control', 'private, no-store')
  users() {
    return this.db.user.findMany({
      where: { role: 'USER' },
      select: summaries,
      orderBy: { name: 'asc' },
    });
  }
  @Access('self')
  @Get('client')
  @Header('Cache-Control', 'private, no-store')
  async client(@Req() req: AccountRequest) {
    const where = { clientId: req.user.userId };
    const [projects, orders, meetings] = await this.db.$transaction([
      this.db.studioProject.findMany({
        where,
        include: { feedback },
        orderBy: { updatedAt: 'desc' },
      }),
      this.db.studioSale.findMany({
        where,
        select: {
          id: true,
          soldAt: true,
          channel: true,
          label: true,
          currency: true,
          amount: true,
        },
        orderBy: { soldAt: 'desc' },
      }),
      this.db.studioMeeting.findMany({
        where,
        select: { id: true, subject: true, start: true, status: true },
        orderBy: { start: 'desc' },
      }),
    ]);
    return { projects, orders, meetings };
  }
  @Access('projects')
  @Get('projects')
  @Header('Cache-Control', 'private, no-store')
  projects() {
    return this.db.studioProject.findMany({
      include: { feedback, client: { select: summaries } },
      orderBy: { updatedAt: 'desc' },
    });
  }
  @Access('projects')
  @Post('projects')
  async createProject(@Body() body: ProjectDto) {
    await this.checkClient(body.clientId);
    return this.db.studioProject.create({ data: body });
  }
  private async changed(result: Promise<{ count: number }>) {
    if (!(await result).count)
      throw new ConflictException(
        'A versão ou a etapa mudou. Recarregue o projeto.',
      );
    return { ok: true };
  }
  @Access('self')
  @Post('projects/:id/feedback')
  async comment(
    @Req() req: AccountRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: CommentDto,
  ) {
    const { version, second, message } = body;
    return this.db.$transaction(async (tx) => {
      await this.changed(
        tx.studioProject.updateMany({
          where: {
            id,
            clientId: req.user.userId,
            version,
            status: { in: ['REVIEW', 'CHANGES'] },
          },
          data: { status: 'CHANGES' },
        }),
      );
      return tx.studioFeedback.create({
        data: { version, second, message, projectId: id },
      });
    });
  }
  @Access('self')
  @Post('projects/:id/approve')
  approve(
    @Req() req: AccountRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: VersionDto,
  ) {
    return this.changed(
      this.db.studioProject.updateMany({
        where: {
          id,
          clientId: req.user.userId,
          version: body.version,
          status: { in: ['REVIEW', 'CHANGES'] },
        },
        data: { status: 'APPROVED' },
      }),
    );
  }
  @Access('projects')
  @Patch('projects/:id/version')
  revise(@Param('id', ParseIntPipe) id: number, @Body() body: FileDto) {
    return this.changed(
      this.db.studioProject.updateMany({
        where: {
          id,
          version: body.version,
          status: { in: ['REVIEW', 'CHANGES'] },
        },
        data: {
          preview: body.url,
          version: { increment: 1 },
          status: 'REVIEW',
        },
      }),
    );
  }
  @Access('projects')
  @Patch('projects/:id/deliver')
  deliver(@Param('id', ParseIntPipe) id: number, @Body() body: FileDto) {
    return this.changed(
      this.db.studioProject.updateMany({
        where: { id, version: body.version, status: 'APPROVED' },
        data: { delivery: body.url, status: 'DELIVERED' },
      }),
    );
  }
  @Access('sales')
  @Get('sales')
  @Header('Cache-Control', 'private, no-store')
  sales(@Query('month') month: string) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[012])$/.test(month))
      throw new BadRequestException('Mês inválido');
    return this.db.studioSale.findMany({
      where: { soldAt: { startsWith: month + '-' } },
      orderBy: [{ soldAt: 'desc' }, { id: 'desc' }],
    });
  }
  @Access('sales')
  @Post('sales')
  async addSales(@Body() dto: SalesDto) {
    const clients = [
      ...new Set(
        dto.sales.map((s) => s.clientId).filter((v): v is number => !!v),
      ),
    ];
    for (const id of clients) await this.checkClient(id);
    return this.db.studioSale.createMany({
      data: dto.sales.map((s) => ({ ...s, reference: s.reference.trim() })),
      skipDuplicates: true,
    });
  }
  @Access('sales')
  @Delete('sales/:id')
  deleteSale(@Param('id', ParseIntPipe) id: number) {
    return this.db.studioSale.deleteMany({ where: { id } });
  }
  @Access('catalog')
  @Post('catalog')
  addEntry(@Body() body: EntryDto) {
    if (!['site', 'video', 'imovel'].includes(body.kind)) {
      const host = new URL(body.url).hostname;
      if (!/^(?:[a-z0-9-]+\.)*(gumroad\.com|hotmart\.com)$/.test(host))
        throw new BadRequestException(
          'Informe um link do Gumroad ou da Hotmart.',
        );
    }
    return this.db.studioEntry.create({ data: body });
  }
  @Access('catalog')
  @Delete('catalog/:id')
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.db.$transaction(async (tx) => {
      const selection = await tx.studioSelection.findUnique({
        where: { id: 1 },
      });
      if (selection)
        await tx.studioSelection.update({
          where: { id: 1 },
          data: {
            featured: selection.featured.filter((k) => k !== 'entry-' + id),
          },
        });
      await tx.studioEntry.deleteMany({ where: { id } });
    });
    return { ok: true };
  }
  @Access('catalog')
  @Put('featured')
  select(@Body() data: SelectionDto) {
    return this.db.studioSelection.upsert({
      where: { id: 1 },
      create: { id: 1, featured: data.featured },
      update: data,
    });
  }
}
