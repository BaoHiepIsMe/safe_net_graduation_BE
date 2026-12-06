import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import {
  GEMINI_MIN_CONFIDENCE,
  GEMINI_TIMEOUT_MS,
  SIM_BALANCE_MAX_VND,
} from './sim-balance.constants';
import { ParsedBalance, redactUssdText } from './ussd-balance.parser';

const answerSchema = z.object({
  balance: z.number().int().min(0).max(SIM_BALANCE_MAX_VND).nullable(),
  currency: z.string(),
  expiresAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  confidence: z.number().min(0).max(1),
});

const PROMPT =
  'Đây là tin trả lời USSD của nhà mạng di động Việt Nam khi tra số dư thuê bao trả trước. ' +
  'Chỉ trích số dư TÀI KHOẢN CHÍNH (TKC) bằng đồng Việt Nam, không cộng tài khoản khuyến mãi. ' +
  'Không thấy số dư tài khoản chính thì balance = null. expiresAt là hạn sử dụng dạng YYYY-MM-DD nếu có. ' +
  'confidence từ 0 đến 1. Tin nhắn:\n';

/**
 * Last resort for a USSD reply the built-in patterns cannot read. The model
 * only extracts the number; comparing it with the threshold and alerting
 * stay in code. Phone numbers are removed before the text leaves the server.
 */
@Injectable()
export class SimBalanceAiService {
  private readonly logger = new Logger(SimBalanceAiService.name);

  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    return Boolean(this.config.get<string>('gemini.apiKey'));
  }

  async extract(text: string): Promise<ParsedBalance | null> {
    const apiKey = this.config.get<string>('gemini.apiKey');
    if (!apiKey) return null;
    const model = this.config.get<string>('gemini.model') ?? 'gemini-2.5-flash';
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: `${PROMPT}${redactUssdText(text)}` }],
              },
            ],
            generationConfig: {
              temperature: 0,
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: {
                  balance: { type: 'INTEGER', nullable: true },
                  currency: { type: 'STRING' },
                  expiresAt: { type: 'STRING', nullable: true },
                  confidence: { type: 'NUMBER' },
                },
                required: ['balance', 'currency', 'confidence'],
              },
            },
          }),
        },
      );
      if (!response.ok) {
        this.logger.warn(`Gemini balance read failed (${response.status})`);
        return null;
      }
      const body = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const raw = body.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) return null;
      const parsed = answerSchema.safeParse(JSON.parse(raw));
      if (
        !parsed.success ||
        parsed.data.balance === null ||
        parsed.data.currency.toUpperCase() !== 'VND' ||
        parsed.data.confidence < GEMINI_MIN_CONFIDENCE
      ) {
        return null;
      }
      return {
        balanceVnd: parsed.data.balance,
        expiresAt: parsed.data.expiresAt ?? null,
      };
    } catch {
      // Never log the USSD text: it is the user's account data.
      this.logger.warn('Gemini balance read failed');
      return null;
    }
  }
}
