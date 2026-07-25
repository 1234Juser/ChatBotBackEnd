import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { Observable, Subject, firstValueFrom } from 'rxjs';import type { AxiosResponse } from 'axios';
import { RedisService, ChatMessage } from './redis/redis.service';
import type { ChatRequest } from './dto/ChatRequest.dto';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);

  constructor(
    private readonly redisService: RedisService,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService
  ) {}

  async initializeRAGIndex(directoryPath: string) {
    this.logger.log('RAG 인덱싱 작업을 시작합니다. 대상 디렉토리: ' + directoryPath);
    const absolutePath = path.resolve(process.cwd(), directoryPath);

    if (!fs.existsSync(absolutePath)) {
      this.logger.warn('지정한 디렉토리가 존재하지 않습니다: ' + absolutePath);
      return;
    }

    const files = fs.readdirSync(absolutePath);
    this.logger.log('읽어올 파일 개수: ' + files.length);

    for (const file of files) {
      const filePath = path.join(absolutePath, file);
      const stat = fs.statSync(filePath);

      if (stat.isFile()) {
        this.logger.log('파일 읽기 및 처리 중: ' + file);
        const fileContent = fs.readFileSync(filePath, 'utf-8');
        await this.processAndStoreDocument(fileContent);
      }
    }
    this.logger.log('모든 문서 파일의 인덱싱 작업이 완료되었습니다.');
  }

  async resetRAGSystem(directoryPath: string) {
    this.logger.log('RAG 시스템 재설정을 시작합니다.');
    await this.redisService.dropVectorIndex();
    await this.redisService.createVectorIndex();
    await this.initializeRAGIndex(directoryPath);
    this.logger.log('RAG 시스템 재설정이 완벽히 완료되었습니다.');
  }

  async generateText(chatRequest: ChatRequest) {
    this.logger.log('일반 텍스트 생성 요청 수신. 세션 ID: ' + chatRequest.sessionId);
    this.logger.log('프롬프트 내용: ' + chatRequest.prompt);

    const existingHistory = await this.redisService.getChatHistory(chatRequest.sessionId);

    const messages: ChatMessage[] = [
      ...existingHistory,
      { role: 'user', content: chatRequest.prompt }
    ];

    const apiKey = this.configService.get('OPENAI_API_KEY');
    const url = 'https://api.openai.com/v1/chat/completions';

    const payload = {
      model: 'gpt-4o',
      messages: messages,
      temperature: 0.7
    };

    const headers = {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json'
    };

    const response = (await firstValueFrom(
      this.httpService.post(url, payload, { headers: headers })
    )) as AxiosResponse<any>;

    const resultText = response.data.choices[0].message.content;

    await this.redisService.saveChatMessage(chatRequest.sessionId, 'user', chatRequest.prompt);
    await this.redisService.saveChatMessage(chatRequest.sessionId, 'assistant', resultText);

    this.logger.log('OpenAI 일반 답변 생성 및 Redis 대화 내역 저장 완료.');
    return resultText;
  }

  async generateTextWithRAG(chatRequest: ChatRequest) {
    this.logger.log('RAG 기반 텍스트 생성 요청 수신. 세션 ID: ' + chatRequest.sessionId);
    this.logger.log('프롬프트 내용: ' + chatRequest.prompt);

    const questionVector = await this.getEmbedding(chatRequest.prompt);
    const retrievedTexts = await this.redisService.searchSimilar(questionVector, 3);

    const context = retrievedTexts.join('\n\n');
    const systemPromptContent = '당신은 제공된 문맥 데이터만을 바탕으로 답변하는 도우미입니다. 문맥에 제시된 내용에 기반하여 명확하게 답변하세요.\n\n[문맥 데이터]\n' + context;

    const existingHistory = await this.redisService.getChatHistory(chatRequest.sessionId);

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPromptContent },
      ...existingHistory,
      { role: 'user', content: chatRequest.prompt }
    ];

    const apiKey = this.configService.get('OPENAI_API_KEY');
    const url = 'https://api.openai.com/v1/chat/completions';

    const payload = {
      model: 'gpt-4o',
      messages: messages,
      temperature: 0.2
    };

    const headers = {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json'
    };

    const response = (await firstValueFrom(
      this.httpService.post(url, payload, { headers: headers })
    )) as AxiosResponse<any>;

    const resultText = response.data.choices[0].message.content;
    const usageData = response.data.usage; // OpenAI 원본 usage 객체 추출

    await this.redisService.saveChatMessage(chatRequest.sessionId, 'user', chatRequest.prompt);
    await this.redisService.saveChatMessage(chatRequest.sessionId, 'assistant', resultText);

    this.logger.log('RAG 기반 답변 생성 및 Redis 대화 내역 저장 완료.');

    // 텍스트와 usage 객체를 같이 반환
    return {
      message: resultText,
      usage: usageData
    };
  }

/**
   * 실시간 스트리밍(SSE) RAG 텍스트 생성
   */
async generateTextWithRAGStream(chatRequest: ChatRequest): Promise<Observable<{ data: string }>> {
  this.logger.log(`[Stream] RAG 스트리밍 요청 수신. 세션 ID: ${chatRequest.sessionId}`);

  // RAG 문맥 추출
  const questionVector = await this.getEmbedding(chatRequest.prompt);
  const retrievedTexts = await this.redisService.searchSimilar(questionVector, 3);
  const context = retrievedTexts.join('\n\n');
  const systemPromptContent =
    '당신은 제공된 문맥 데이터만을 바탕으로 답변하는 도우미입니다. 문맥에 제시된 내용에 기반하여 명확하게 답변하세요.\n\n[문맥 데이터]\n' +
    context;

  // 히스토리 구성 (프롬프트 캐싱 유지를 위해 System Prompt를 최상단에 배치)
  const existingHistory = await this.redisService.getChatHistory(chatRequest.sessionId);
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPromptContent },
    ...existingHistory,
    { role: 'user', content: chatRequest.prompt },
  ];

  const apiKey = this.configService.get<string>('OPENAI_API_KEY');
  const url = 'https://api.openai.com/v1/chat/completions';

  const payload = {
    model: 'gpt-4o',
    messages,
    temperature: 0.2,
    stream: true, // ★ 실시간 스트리밍 옵션
    stream_options: { include_usage: true }, // ★ 캐싱 및 토큰 정보 포함 옵션
  };

  const subject = new Subject<{ data: string }>();
  let fullResponseText = '';

  try {
    // Axios 스트림 요청
    const response = await this.httpService.axiosRef.post(url, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      responseType: 'stream',
    });

    const stream = response.data;

    stream.on('data', (chunk: Buffer) => {
      const lines = chunk
        .toString('utf8')
        .split('\n')
        .filter((line) => line.trim() !== '');

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const dataStr = line.replace(/^data: /, '').trim();

          if (dataStr === '[DONE]') {
            // 스트림 종료 알림
            subject.next({ data: JSON.stringify({ done: true }) });
            subject.complete();

            // 전체 수신 완료 후 Redis에 질문/답변 저장
            this.redisService.saveChatMessage(chatRequest.sessionId, 'user', chatRequest.prompt);
            this.redisService.saveChatMessage(chatRequest.sessionId, 'assistant', fullResponseText);
            return;
          }

          try {
            const parsed = JSON.parse(dataStr);
            const content = parsed.choices?.[0]?.delta?.content || '';

            if (content) {
              fullResponseText += content;
              // 실시간 글자 데이터 전송
              subject.next({ data: JSON.stringify({ content }) });
            }

            // 캐싱 및 토큰 사용량 데이터 전송
            if (parsed.usage) {
              subject.next({ data: JSON.stringify({ usage: parsed.usage }) });
            }
          } catch (e) {
            // JSON 파싱 에러 무시
          }
        }
      }
    });

    stream.on('error', (err: any) => {
      this.logger.error('OpenAI Stream 에러 발생', err);
      subject.error(err);
    });
  } catch (error) {
    this.logger.error('Stream 요청 시작 실패', error);
    throw error;
  }

  return subject.asObservable();
}




  private async processAndStoreDocument(content: string) {
    const chunks = this.splitTextIntoChunks(content, 1000);
    this.logger.log('문서를 ' + chunks.length + '개의 조각으로 분할했습니다.');

    for (const chunk of chunks) {
      const vector = await this.getEmbedding(chunk);
      const docId = Date.now().toString() + '_' + Math.random().toString(36).substring(2, 9);

      await this.redisService.saveDocument(docId, chunk, vector);
    }
  }

  private async getEmbedding(text: string): Promise<number[]> {
    const apiKey = this.configService.get('OPENAI_API_KEY');
    const url = 'https://api.openai.com/v1/embeddings';

    const payload = {
      model: 'text-embedding-3-small',
      input: text
    };

    const headers = {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json'
    };

    const response = (await firstValueFrom(
      this.httpService.post(url, payload, { headers: headers })
    )) as AxiosResponse<any>;

    return response.data.data[0].embedding;
  }

  private splitTextIntoChunks(text: string, maxChunkSize: number): string[] {
    const chunks: string[] = [];
    let remainingText = text;

    while (remainingText.length > 0) {
      if (remainingText.length <= maxChunkSize) {
        chunks.push(remainingText.trim());
        break;
      }

      let cutIndex = remainingText.lastIndexOf('\n\n', maxChunkSize);

      if (cutIndex === -1 || cutIndex === 0) {
        cutIndex = remainingText.lastIndexOf('\n', maxChunkSize);
      }

      if (cutIndex === -1 || cutIndex === 0) {
        cutIndex = remainingText.lastIndexOf(' ', maxChunkSize);
      }

      if (cutIndex === -1 || cutIndex === 0) {
        cutIndex = maxChunkSize;
      }

      const chunk = remainingText.substring(0, cutIndex).trim();
      if (chunk.length > 0) {
        chunks.push(chunk);
      }

      remainingText = remainingText.substring(cutIndex).trim();
    }

    return chunks;
  }
}