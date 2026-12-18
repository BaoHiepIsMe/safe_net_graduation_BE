import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { DailyStatusSummary } from './dto/daily-status.dto';

const responseSchema = z.object({ summary: z.string().trim().min(1).max(900) });
type Metrics = {
  reminders: DailyStatusSummary['reminders'];
  usageSeconds: number | null;
  limitMinutes: number | null;
  live: boolean;
};

@Injectable()
export class DailyStatusAiService {
  private readonly logger = new Logger(DailyStatusAiService.name);
  constructor(private readonly config: ConfigService) {}

  // Only numeric aggregates shared by every authorized viewer. No reminder
  // text, app list, precise location, SOS details, family or account IDs.
  async summarize(metrics: Metrics): Promise<string | null> {
    const key = this.config.get<string>('gemini.apiKey');
    if (
      !key ||
      (!metrics.reminders.occurrenceCount && metrics.usageSeconds === null)
    )
      return null;
    const model = this.config.get<string>('gemini.model') ?? 'gemini-2.5-flash';
    const prompt = [
      'Viết 2-3 câu tiếng Việt dễ hiểu cho gia đình, chỉ dựa trên số liệu JSON.',
      'Đây là lượt xác nhận lịch nhắc, không chứng minh đã uống thuốc. Đúng hạn nếu xác nhận trễ tối đa 10 phút.',
      'Nếu live=true thì ngày chưa kết thúc. Không tính chưa xác nhận là bỏ lỡ.',
      'Chỉ so sánh tỷ lệ hoàn thành với 7 ngày trước nếu có đủ số liệu và ngày đã kết thúc.',
      'Không suy diễn an toàn, chẩn đoán, đưa lời khuyên y tế hoặc thêm dữ kiện. Bỏ qua trường null. Không dùng Markdown.',
      JSON.stringify(metrics),
    ].join('\n');
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key,
          },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.15,
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: { summary: { type: 'STRING' } },
                required: ['summary'],
              },
            },
          }),
        },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const raw = body.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) return null;
      return responseSchema.parse(JSON.parse(raw)).summary;
    } catch {
      this.logger.warn('Daily report analysis unavailable');
      return null;
    }
  }
}
