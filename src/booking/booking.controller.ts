import type { AccountRequest } from '../studio/access';
import { Access, StudioGuard } from '../studio/access';
import {
  Body,
  Req,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { BookingService } from './booking.service';
import { CreateBookingDto } from './dto/create-booking.dto';
import { RateLimit, RateLimitGuard } from '../common/security/rate-limit.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

// Público: qualquer visitante vê os horários livres e envia um pedido.
@Controller('booking')
@UseGuards(RateLimitGuard)
export class BookingController {
  constructor(private readonly booking: BookingService) {}

  @Get('slots')
  @RateLimit({ limit: 120, windowSec: 15 * 60 })
  @Header('Cache-Control', 'no-store')
  slots() {
    return this.booking.getSlots();
  }

  @Post('mine')
  @UseGuards(JwtAuthGuard, StudioGuard)
  @Access('self')
  @RateLimit({ limit: 20, windowSec: 60 * 60 })
  mine(@Body() body: CreateBookingDto, @Req() req: AccountRequest) {
    return this.booking.request(body, req.user.userId);
  }

  @Post()
  @RateLimit({ limit: 20, windowSec: 60 * 60 })
  request(@Body() body: CreateBookingDto) {
    return this.booking.request(body);
  }
}

// ADMIN ou responsável autorizado: aprovar ou recusar pedidos.
@ApiBearerAuth()
@Controller('booking/admin')
@UseGuards(JwtAuthGuard, StudioGuard)
@Access('requests')
export class BookingAdminController {
  constructor(private readonly booking: BookingService) {}

  @Get('pending')
  @Header('Cache-Control', 'no-store')
  pending() {
    return this.booking.listPending();
  }

  @Post(':id/approve')
  approve(@Param('id') id: string) {
    return this.booking.approve(id);
  }

  @Delete(':id')
  reject(@Param('id') id: string) {
    return this.booking.reject(id);
  }
}
