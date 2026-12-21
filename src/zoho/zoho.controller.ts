import { Access, StudioGuard } from '../studio/access';
import {
  Controller,
  Get,
  Header,
  Req,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ZohoService } from './zoho.service';
import { ZohoEventDto, UpdateZohoEventDto } from './dto/zoho-event.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';

// A leitura compartilhada exige a permissão planner e o calendário TNK.
// Criar, editar e excluir eventos é só para ADMIN.
@ApiBearerAuth()
@Controller('zoho')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ZohoController {
  constructor(private readonly zohoService: ZohoService) {}

  @Get('events')
  @UseGuards(StudioGuard)
  @Access('planner')
  @Header('Cache-Control', 'private, no-store')
  async getEvents(
    @Req() req: { user: { role: string } },
    @Query('calendar') calendar?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const events = await this.zohoService.getEvents(calendar, from, to);
    if (req.user.role === 'ADMIN') return events;

    // A agenda pessoal inclui contatos de pedidos, mesmo após a aprovação.
    // O planejamento compartilhado não deve revelar esses dados nem convidados.
    return events.map((event) => {
      const restricted = event.calendar === 'personal' || event.isPrivate;
      return {
        id: event.id,
        title:
          event.isPrivate ||
          (restricted &&
            /^(?:⏳\s*)?(?:PENDENTE|Reunião)\s*·/.test(event.title))
            ? 'Ocupado'
            : event.title,
        start: event.start,
        end: event.end,
        rrule: event.rrule,
        duration: event.duration,
        backgroundColor: event.backgroundColor,
        borderColor: event.borderColor,
        calendar: event.calendar,
        status: event.status,
        description: restricted ? undefined : event.description,
      };
    });
  }

  @Get('events/:id')
  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  getEvent(
    @Query('calendar') calendar: string | undefined,
    @Param('id') id: string,
  ) {
    return this.zohoService.getEvent(calendar, id);
  }

  @Post('events')
  @Roles('ADMIN')
  createEvent(
    @Query('calendar') calendar: string | undefined,
    @Body() body: ZohoEventDto,
  ) {
    return this.zohoService.createEvent(calendar, body);
  }

  @Put('events/:id')
  @Roles('ADMIN')
  updateEvent(
    @Query('calendar') calendar: string | undefined,
    @Param('id') id: string,
    @Body() body: UpdateZohoEventDto,
    @Query('onDate') onDate?: string,
  ) {
    return this.zohoService.updateEvent(calendar, id, body, onDate);
  }

  @Delete('events/:id')
  @Roles('ADMIN')
  deleteEvent(
    @Query('calendar') calendar: string | undefined,
    @Param('id') id: string,
    @Query('etag') etag?: string,
    @Query('onDate') onDate?: string,
  ) {
    return this.zohoService.deleteEvent(calendar, id, etag, onDate);
  }
}
