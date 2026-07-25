import { Controller, Post, Body, OnModuleInit, Logger, Sse } from '@nestjs/common';
import { AppService } from './app.service';
import type { ChatRequest } from './dto/ChatRequest.dto';
import type { ChatResponse } from './dto/ChatResponse.dto';
import { Observable } from 'rxjs';

@Controller('openai')
export class AppController implements OnModuleInit {
  private readonly logger = new Logger(AppController.name);

  constructor(private readonly appService: AppService) {}

  async onModuleInit() {
    this.logger.log('AppController가 초기화되었습니다. 문서 인덱싱을 수행합니다.');
    const ragDirectory = 'src/rag';
    await this.appService.initializeRAGIndex(ragDirectory);
  }

  @Post('chat')
  async chat(@Body() chatRequest: ChatRequest): Promise<any> {
    this.logger.log('POST /openai/chat 엔드포인트 호출됨 (RAG 적용)');
    try {
      const result = await this.appService.generateTextWithRAG(chatRequest);
      return {
        success: true,
        message: result.message,
        usage: result.usage // 포스트맨 응답에 usage 객체 표시
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      this.logger.error('POST /openai/chat 처리 중 에러 발생: ' + errorMessage, errorStack);
      return { success: false, message: errorMessage };
    }
  }

 /**
   *  프론트엔드 실시간 연동용 스트리밍 API
   * 
   */ 
  @Post('chat-stream')
  @Sse()
  async chatStream(@Body() chatRequest: ChatRequest): Promise<Observable<{ data: string }>> {
    this.logger.log('POST /openai/chat-stream 엔드포인트 호출됨 (스트리밍 RAG)');
    return this.appService.generateTextWithRAGStream(chatRequest);
  }

  @Post('reset-rag')
  async resetRAG() {
    this.logger.log('POST /openai/reset-rag 엔드포인트 호출됨');
    try {
      const ragDirectory = 'src/rag';
      await this.appService.resetRAGSystem(ragDirectory);
      return { message: 'RAG 시스템이 성공적으로 초기화되었습니다.' };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      this.logger.error('POST /openai/reset-rag 처리 중 에러 발생: ' + errorMessage, errorStack);
      return { message: '초기화 실패: ' + errorMessage };
    }
  }

  
}