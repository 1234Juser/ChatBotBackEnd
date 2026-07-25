import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private redis: Redis;

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get('REDIS_URL') || 'redis://localhost:6379';
    this.redis = new Redis(redisUrl);
  }

  async onModuleInit() {
    try {
      this.redis.on('connect', () => {
        this.logger.log('ioredis 클라이언트 연결에 성공했습니다.');
      });
      this.redis.on('error', (err) => {
        this.logger.error('ioredis 연결 오류 발생: ' + err.message, err.stack);
      });
      await this.createVectorIndex();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      this.logger.error('Redis 초기화 중 오류 발생: ' + errorMessage, errorStack);
    }
  }

  async onModuleDestroy() {
    await this.redis.quit();
    this.logger.log('ioredis 연결이 종료되었습니다.');
  }

  async createVectorIndex() {
    try {
      await this.redis.call(
        'FT.CREATE', 'idx:docs',
        'ON', 'JSON',
        'PREFIX', '1', 'doc:',
        'SCHEMA',
        '$.vector', 'AS', 'vector', 'VECTOR', 'FLAT', '6', 'TYPE', 'FLOAT32', 'DIM', '1536', 'DISTANCE_METRIC', 'COSINE',
        '$.text', 'AS', 'text', 'TEXT'
      );
      this.logger.log('Redis Vector Index (idx:docs) 생성이 완료되었습니다.');
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e);
      this.logger.warn('Redis Vector Index가 이미 존재하거나 생성 중 경고 발생: ' + errorMessage);
    }
  }

  async dropVectorIndex() {
    try {
      await this.redis.call('FT.DROPINDEX', 'idx:docs', 'DD');
      this.logger.log('기존 Redis Vector Index 및 데이터를 성공적으로 삭제했습니다.');
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e);
      this.logger.warn('Redis Vector Index 삭제 중 경고 발생: ' + errorMessage);
    }
  }

  async saveDocument(id: string, text: string, vector: number[]) {
    const key = 'doc:' + id;
    const documentData = JSON.stringify({
      text: text,
      vector: vector
    });

    await this.redis.call('JSON.SET', key, '$', documentData);
    this.logger.log('문서 조각이 저장되었습니다. Key: ' + key);
  }

  async searchSimilar(queryVector: number[], topK: number) {
    this.logger.log('Redis 유사도 검색을 수행합니다. TopK: ' + topK);
    const buffer = Buffer.from(new Float32Array(queryVector).buffer);

    const eqSign = String.fromCharCode(61);
    const gtSign = String.fromCharCode(62);
    const knnQuery = '*' + eqSign + gtSign + '[KNN ' + topK + ' @vector $BLOB AS distance]';

    const rawResults = await this.redis.call(
      'FT.SEARCH',
      'idx:docs',
      knnQuery,
      'PARAMS', '2', 'BLOB', buffer,
      'SORTBY', 'distance',
      'DIALECT', '2'
    );

    const retrievedTexts: string[] = [];

    if (Array.isArray(rawResults) && rawResults.length > 1) {
      for (let i = 1; i < rawResults.length; i += 2) {
        const docFields = rawResults[i + 1];
        if (Array.isArray(docFields)) {
          for (let j = 0; j < docFields.length; j += 2) {
            const fieldName = docFields[j];
            const fieldValue = docFields[j + 1];

            if (fieldName === '$' || fieldName === 'text') {
              try {
                const parsed = JSON.parse(fieldValue as string);
                if (parsed && parsed.text) {
                  retrievedTexts.push(parsed.text);
                }
              } catch (e) {
                retrievedTexts.push(fieldValue as string);
              }
            }
          }
        }
      }
    }

    this.logger.log('Redis 유사도 검색 완료. 추출된 문서 조각 수: ' + retrievedTexts.length);
    return retrievedTexts;
  }

  async saveChatMessage(sessionId: string, role: 'user' | 'assistant' | 'system', content: string) {
    const key = 'chat:history:' + sessionId;
    const messageData = JSON.stringify({ role: role, content: content });
    await this.redis.rpush(key, messageData);
    await this.redis.expire(key, 86400);
    this.logger.log('대화 내역이 Redis에 저장되었습니다. Session: ' + sessionId + ', Role: ' + role);
  }

  async getChatHistory(sessionId: string): Promise<ChatMessage[]> {
    const key = 'chat:history:' + sessionId;
    const rawMessages = await this.redis.lrange(key, 0, -1);
    const history: ChatMessage[] = rawMessages.map((item) => JSON.parse(item));
    this.logger.log('Redis에서 대화 내역 조회 완료. Session: ' + sessionId + ', Count: ' + history.length);
    return history;
  }
}