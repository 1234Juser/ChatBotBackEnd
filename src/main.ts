import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: true,
    credentials: true
  });

  const port = 3000;
  await app.listen(port);
  logger.log('NestJS 애플리케이션 서버가 ' + port + '번 포트에서 성공적으로 구동되었습니다.');
}
bootstrap();