import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '../constants/error-codes';
import { CameraServiceGuard } from './camera-service.guard';

const TOKEN = 't'.repeat(40);

function context(authorization?: string) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization } }),
    }),
  } as unknown as ExecutionContext;
}

function guard(token = TOKEN) {
  const config = { get: jest.fn().mockReturnValue(token) };
  return new CameraServiceGuard(config as unknown as ConfigService);
}

describe('CameraServiceGuard', () => {
  it('lets the configured service token in', () => {
    expect(guard().canActivate(context(`Bearer ${TOKEN}`))).toBe(true);
  });

  it('rejects a missing, malformed or wrong token', () => {
    for (const header of [undefined, TOKEN, 'Bearer ', `Bearer ${TOKEN}x`]) {
      expect(() => guard().canActivate(context(header))).toThrow(
        expect.objectContaining({ code: ErrorCode.UNAUTHORIZED }),
      );
    }
  });

  it('is unavailable, not open, when no token is configured', () => {
    expect(() => guard('').canActivate(context('Bearer '))).toThrow(
      expect.objectContaining({ code: ErrorCode.DEPENDENCY_UNAVAILABLE }),
    );
  });
});
