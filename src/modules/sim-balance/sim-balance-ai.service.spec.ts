import { ConfigService } from '@nestjs/config';
import { SimBalanceAiService } from './sim-balance-ai.service';

function service(apiKey = 'key') {
  const config = {
    get: jest.fn((key: string) =>
      key === 'gemini.apiKey' ? apiKey : 'gemini-2.5-flash',
    ),
  } as unknown as ConfigService;
  return new SimBalanceAiService(config);
}

function geminiAnswer(answer: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: () =>
      Promise.resolve({
        candidates: [
          { content: { parts: [{ text: JSON.stringify(answer) }] } },
        ],
      }),
  } as unknown as Response;
}

describe('SimBalanceAiService', () => {
  const fetchSpy = jest.spyOn(global, 'fetch');
  afterEach(() => fetchSpy.mockReset());
  afterAll(() => fetchSpy.mockRestore());

  it('does nothing without an API key', async () => {
    await expect(service('').extract('TKC 1d')).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps balance and date in the AI request while hiding the subscriber', async () => {
    fetchSpy.mockResolvedValue(
      geminiAnswer({
        balance: 20000,
        currency: 'VND',
        expiresAt: '2026-12-31',
        confidence: 0.9,
      }),
    );
    await service().extract('TB 090.123.4567 con 20.000 31-12-2026');
    const body = fetchSpy.mock.calls[0][1]?.body;
    expect(body).toContain('TB [SO] con 20.000 31-12-2026');
    expect(body).not.toContain('090.123.4567');
  });

  it('sends the reply without phone numbers and returns a confident VND amount', async () => {
    fetchSpy.mockResolvedValue(
      geminiAnswer({
        balance: 8500,
        currency: 'VND',
        expiresAt: '2027-01-15',
        confidence: 0.9,
      }),
    );
    await expect(
      service().extract('Thue bao 0912345678 con 8 nghin 5 tram dong'),
    ).resolves.toEqual({ balanceVnd: 8500, expiresAt: '2027-01-15' });
    const [, init] = fetchSpy.mock.calls[0];
    const body = (init as RequestInit).body as string;
    expect(body).not.toContain('0912345678');
    expect(body).toContain('[SO]');
    expect((init as RequestInit).headers).toMatchObject({
      'x-goog-api-key': 'key',
    });
  });

  it.each([
    [{ balance: null, currency: 'VND', confidence: 0.9 }],
    [{ balance: 8500, currency: 'USD', confidence: 0.9 }],
    [{ balance: 8500, currency: 'VND', confidence: 0.3 }],
    [{ balance: -1, currency: 'VND', confidence: 0.9 }],
  ])('rejects an unusable answer %p', async (answer) => {
    fetchSpy.mockResolvedValue(geminiAnswer(answer));
    await expect(service().extract('???')).resolves.toBeNull();
  });

  it('treats an HTTP error or a timeout as unreadable', async () => {
    fetchSpy.mockResolvedValue(geminiAnswer({}, false));
    await expect(service().extract('???')).resolves.toBeNull();
    fetchSpy.mockRejectedValue(new Error('timeout'));
    await expect(service().extract('???')).resolves.toBeNull();
  });
});
