import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RedisModule } from './redis/redis.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true
    }),
    HttpModule.register({
      timeout: 30000,
      maxRedirects: 5
    }),
    RedisModule
  ],
  controllers: [AppController],
  providers: [AppService]
})
export class AppModule {}