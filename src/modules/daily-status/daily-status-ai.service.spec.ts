import { ConfigService } from '@nestjs/config';
import { DailyStatusAiService } from './daily-status-ai.service';

describe('Daily report Gemini fallback', () => {
  const metrics = {
    live: true,
    usageSeconds: null,
    limitMinutes: null,
    reminders: {
      occurrenceCount: 1,
      notificationProcessedCount: 1,
      missedCount: 0,
    },
  };
  afterEach(() => jest.restoreAllMocks());
  it('does not contact a provider when not configured', async () => {
    const request = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('unexpected'));
    const service = new DailyStatusAiService(new ConfigService());
    expect(await service.summarize(metrics)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
  it('handles invalid responses and a valid summary without any real network', async () => {
    const request = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: JSON.stringify({ summary: 'Đã xác nhận.' }) },
                  ],
                },
              },
            ],
          }),
        ),
      );
    const service = new DailyStatusAiService(
      new ConfigService({ gemini: { apiKey: 'test-only', model: 'mock' } }),
    );
    expect(await service.summarize(metrics)).toBeNull();
    expect(await service.summarize(metrics)).toBe('Đã xác nhận.');
    expect(request.mock.calls[0][0]).not.toContain('test-only');
  });
});
