import {
  StudioController,
  CatalogController,
} from './studio/studio.controller';
import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { UsersModule } from './users/users.module';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from '@nestjs/config';
import { LoggerMiddleware } from './common/middleware/logger.middleware';
import { MondayModule } from './monday/monday.module';
import { ZohoModule } from './zoho/zoho.module';
import { MetricsModule } from './metrics/metrics.module';
import { BookingModule } from './booking/booking.module';
import { TasksModule } from './tasks/tasks.module';
import { WealthModule } from './wealth/wealth.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    MondayModule,
    UsersModule,
    PrismaModule,
    AuthModule,
    ZohoModule,
    MetricsModule,
    BookingModule,
    TasksModule,
    WealthModule,
  ],
  controllers: [
    AppController,
    HealthController,
    StudioController,
    CatalogController,
  ],
  providers: [AppService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggerMiddleware).forRoutes('*');
  }
}
