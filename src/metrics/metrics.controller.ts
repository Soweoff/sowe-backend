import { Access, StudioGuard } from '../studio/access';
import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { MetricsService } from './metrics.service';
import { parsePeriod } from './youtube.utils';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

// Métricas dos canais: painel interno, acesso por permissão.
@ApiBearerAuth()
@Controller('metrics')
@UseGuards(JwtAuthGuard, StudioGuard)
@Access('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get('youtube')
  getYoutube(@Query('days') days?: string) {
    const period = parsePeriod(days);
    if (period === null) {
      throw new BadRequestException('days deve ser 30, 90 ou 365.');
    }
    return this.metricsService.getYoutube(period);
  }
}
